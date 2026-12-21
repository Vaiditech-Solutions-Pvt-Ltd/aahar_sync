const sseService = require('./sseService');
const pool = require('../config/db');

class SyncService {
  constructor() {
    // In-memory cache of latest state per restaurantId and licenseKey
    // Key: restaurantId / licenseKey, Value: { timestamp, payload, lastReceivedAt }
    this.liveStore = new Map();

    // In-memory Auth Registry: maps identifier (mobile/username/email) -> Map<restaurantId, record>
    // Preserves multiple outlets sharing the same mobile number without overwriting each other.
    this.authStore = new Map();
    // Tracks which authStore keys belong to each restaurantId so stale accounts get pruned cleanly
    this.restaurantAuthKeys = new Map();
  }

  /**
   * Registers an auth record under a given key without overwriting other outlets.
   */
  _addAuthIndex(key, rid, record) {
    if (!key) return;
    if (!this.authStore.has(key)) {
      this.authStore.set(key, new Map());
    }
    this.authStore.get(key).set(rid, record);

    if (!this.restaurantAuthKeys.has(rid)) {
      this.restaurantAuthKeys.set(rid, new Set());
    }
    this.restaurantAuthKeys.get(rid).add(key);
  }

  /**
   * Removes stale auth records for a specific restaurant before re-indexing its owner_accounts.
   */
  _clearAuthForRestaurant(rid) {
    const keys = this.restaurantAuthKeys.get(rid);
    if (!keys) return;
    for (const k of keys) {
      const bucket = this.authStore.get(k);
      if (bucket) {
        bucket.delete(rid);
        if (bucket.size === 0) {
          this.authStore.delete(k);
        }
      }
    }
    this.restaurantAuthKeys.delete(rid);
  }

  /**
   * Ingests payload from local POS sync worker.
   */
  ingest(restaurantId, payload) {
    const rid = String(restaurantId);

    // Validate minimum payload structure
    if (!payload || typeof payload !== 'object') {
      throw new Error('Malformed sync payload.');
    }

    const licenseKey = payload.sync_license_key || '';

    const stateRecord = {
      restaurantId: parseInt(rid, 10),
      licenseKey: licenseKey,
      lastReceivedAt: new Date().toISOString(),
      payload: {
        ...payload,
        server_timestamp: new Date().toISOString(),
      },
    };

    // Store in live cache by both restaurantId and licenseKey
    this.liveStore.set(rid, stateRecord);
    if (licenseKey) {
      this.liveStore.set(licenseKey, stateRecord);
    }

    // Edge-Relay: Register Owner Auth Users from Local Snapshot (multi-outlet safe)
    if (Array.isArray(payload.owner_accounts)) {
      this._clearAuthForRestaurant(rid);
      for (const u of payload.owner_accounts) {
        const record = {
          user: u,
          payload: stateRecord.payload,
          restaurantId: parseInt(rid, 10),
          licenseKey: licenseKey,
        };
        if (u.mobile_number) {
          this._addAuthIndex(String(u.mobile_number).trim(), rid, record);
        }
        if (u.username) {
          this._addAuthIndex(String(u.username).trim().toLowerCase(), rid, record);
        }
        if (u.email) {
          this._addAuthIndex(String(u.email).trim().toLowerCase(), rid, record);
        }
      }

      if (payload.owner_accounts.length > 0) {
        // Asynchronously upsert into Cloud DB for permanent persistence (fail-safe)
        this.persistEdgeAuthToDb(parseInt(rid, 10), licenseKey, payload).catch((e) => {
          console.warn('[SyncService persistEdgeAuthToDb warning]:', e.message);
        });
      }
    }

    // Broadcast immediately to all connected owner dashboards
    const clientsNotified = sseService.broadcastToRestaurant(rid, stateRecord.payload);

    return {
      success: true,
      restaurantId: rid,
      licenseKey: licenseKey,
      receivedAt: stateRecord.lastReceivedAt,
      clientsNotified,
    };
  }

  /**
   * Find ALL authorized outlet records from live edge snapshots by mobile, username, or email.
   */
  findAuthUsers(identifier) {
    if (!identifier) return [];
    const clean = String(identifier).trim();
    const byRid = new Map();

    const exactBucket = this.authStore.get(clean);
    if (exactBucket) {
      for (const [rid, rec] of exactBucket.entries()) {
        byRid.set(rid, rec);
      }
    }

    const lowerBucket = this.authStore.get(clean.toLowerCase());
    if (lowerBucket) {
      for (const [rid, rec] of lowerBucket.entries()) {
        if (!byRid.has(rid)) {
          byRid.set(rid, rec);
        }
      }
    }

    return Array.from(byRid.values());
  }

  /**
   * Find an authorized user from live edge snapshots by mobile, username, or email.
   */
  findAuthUser(identifier) {
    const list = this.findAuthUsers(identifier);
    return list.length > 0 ? list[0] : null;
  }

  /**
   * Asynchronously auto-provisions or updates the restaurant and owner in Cloud MySQL.
   */
  async persistEdgeAuthToDb(restaurantId, licenseKey, payload) {
    try {
      if (!licenseKey || !payload || !Array.isArray(payload.owner_accounts)) return;

      const restName = payload.restaurant?.name || `Restaurant #${restaurantId}`;
      const restPhone = payload.restaurant?.phone || '';
      const restCity = payload.restaurant?.city || '';

      // 1. Ensure restaurant exists and keep cloud_sync_dashboard flag synchronized in vaidi_restaurant_master
      const addonJson = JSON.stringify({ cloud_sync_dashboard: payload.disabled ? 0 : 1 });
      let matchedRid = restaurantId;
      const [rRows] = await pool.query(
        'SELECT id FROM vaidi_restaurant_master WHERE sync_license_key = ? LIMIT 1',
        [licenseKey]
      );

      if (rRows.length === 0) {
        const [insertRes] = await pool.query(
          `INSERT INTO vaidi_restaurant_master 
             (restaurant_name, mobile_no, city, status, addon_features, sync_license_key) 
           VALUES (?, ?, ?, 'Active', ?, ?)
           ON DUPLICATE KEY UPDATE 
             restaurant_name = VALUES(restaurant_name),
             addon_features = VALUES(addon_features),
             sync_license_key = VALUES(sync_license_key),
             status = 'Active'`,
          [restName, restPhone, restCity, addonJson, licenseKey]
        );
        matchedRid = insertRes.insertId || restaurantId;
      } else {
        matchedRid = rRows[0].id;
        await pool.query(
          'UPDATE vaidi_restaurant_master SET restaurant_name = ?, addon_features = ? WHERE id = ?',
          [restName, addonJson, matchedRid]
        );
      }

      // 2. Ensure each owner user exists for this specific restaurant in vaidi_users (multi-outlet safe)
      for (const u of payload.owner_accounts) {
        const mob = String(u.mobile_number || '').trim();
        const uname = String(u.username || mob || 'admin').trim();
        const pHash = u.password_hash || '';

        if (!mob && !uname) continue;

        const [uRows] = await pool.query(
          `SELECT id FROM vaidi_users 
           WHERE restaurant_id = ? 
             AND ((mobile_number = ? AND mobile_number != "") OR username = ?)
           LIMIT 1`,
          [matchedRid, mob, uname]
        );

        if (uRows.length === 0) {
          const email = u.email || `${mob || uname}@aahar.live`;
          try {
            await pool.query(
              `INSERT INTO vaidi_users 
                 (username, first_name, last_name, email, mobile_number, password_hash, restaurant_id, role_id, status)
               VALUES (?, ?, ?, ?, ?, ?, ?, 4, 'Active')`,
              [
                uname,
                u.first_name || 'Restaurant',
                u.last_name || 'Owner',
                email,
                mob,
                pHash,
                matchedRid,
              ]
            );
          } catch (dupErr) {
            // If DB has a UNIQUE constraint on username/email across outlets, suffix username/email while keeping mobile_number linked
            if (dupErr && dupErr.code === 'ER_DUP_ENTRY') {
              await pool.query(
                `INSERT INTO vaidi_users 
                   (username, first_name, last_name, email, mobile_number, password_hash, restaurant_id, role_id, status)
                 VALUES (?, ?, ?, ?, ?, ?, ?, 4, 'Active')`,
                [
                  `${uname}_r${matchedRid}`,
                  u.first_name || 'Restaurant',
                  u.last_name || 'Owner',
                  `${mob || uname}_r${matchedRid}@aahar.live`,
                  mob,
                  pHash,
                  matchedRid,
                ]
              );
            } else {
              throw dupErr;
            }
          }
        } else {
          // Keep password_hash up to date without reassigning restaurant_id across outlets
          await pool.query(
            'UPDATE vaidi_users SET password_hash = ?, status = "Active" WHERE id = ?',
            [pHash, uRows[0].id]
          );
        }
      }
    } catch (err) {
      console.error('[persistEdgeAuthToDb error]:', err.message);
    }
  }

  /**
   * Retrieves latest cached state for owner when they first open the app.
   */
  getLatestState(restaurantId) {
    const rid = String(restaurantId);
    return this.liveStore.get(rid) || null;
  }
}

module.exports = new SyncService();
