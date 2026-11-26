const sseService = require('./sseService');
const pool = require('../config/db');

class SyncService {
  constructor() {
    // In-memory cache of latest state per restaurantId and licenseKey
    // Key: restaurantId / licenseKey, Value: { timestamp, payload, lastReceivedAt }
    this.liveStore = new Map();

    // In-memory Auth Registry: maps mobile/username -> { user, payload, restaurantId, licenseKey }
    this.authStore = new Map();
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

    // Edge-Relay: Register Owner Auth Users from Local Snapshot
    if (Array.isArray(payload.owner_accounts) && payload.owner_accounts.length > 0) {
      for (const u of payload.owner_accounts) {
        const record = {
          user: u,
          payload: stateRecord.payload,
          restaurantId: parseInt(rid, 10),
          licenseKey: licenseKey,
        };
        if (u.mobile_number) {
          this.authStore.set(String(u.mobile_number).trim(), record);
        }
        if (u.username) {
          this.authStore.set(String(u.username).trim().toLowerCase(), record);
        }
        if (u.email) {
          this.authStore.set(String(u.email).trim().toLowerCase(), record);
        }
      }

      // Asynchronously upsert into Cloud DB for permanent persistence (fail-safe)
      this.persistEdgeAuthToDb(parseInt(rid, 10), licenseKey, payload).catch((e) => {
        console.warn('[SyncService persistEdgeAuthToDb warning]:', e.message);
      });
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
   * Find an authorized user from live edge snapshots by mobile, username, or email.
   */
  findAuthUser(identifier) {
    if (!identifier) return null;
    const clean = String(identifier).trim();
    return this.authStore.get(clean) || this.authStore.get(clean.toLowerCase()) || null;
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

      // 1. Ensure restaurant exists in vaidi_restaurant_master
      let matchedRid = restaurantId;
      const [rRows] = await pool.query(
        'SELECT id FROM vaidi_restaurant_master WHERE sync_license_key = ? LIMIT 1',
        [licenseKey]
      );

      if (rRows.length === 0) {
        // Try match by id or insert
        const [insertRes] = await pool.query(
          `INSERT INTO vaidi_restaurant_master 
             (restaurant_name, mobile_no, city, status, addon_features, sync_license_key) 
           VALUES (?, ?, ?, 'Active', '{"cloud_sync_dashboard":1}', ?)
           ON DUPLICATE KEY UPDATE 
             restaurant_name = VALUES(restaurant_name),
             sync_license_key = VALUES(sync_license_key),
             status = 'Active'`,
          [restName, restPhone, restCity, licenseKey]
        );
        matchedRid = insertRes.insertId || restaurantId;
      } else {
        matchedRid = rRows[0].id;
      }

      // 2. Ensure each owner user exists in vaidi_users
      for (const u of payload.owner_accounts) {
        const mob = String(u.mobile_number || '').trim();
        const uname = String(u.username || mob || 'admin').trim();
        const pHash = u.password_hash || '';

        if (!mob && !uname) continue;

        const [uRows] = await pool.query(
          'SELECT id FROM vaidi_users WHERE (mobile_number = ? AND mobile_number != "") OR username = ? LIMIT 1',
          [mob, uname]
        );

        if (uRows.length === 0) {
          await pool.query(
            `INSERT INTO vaidi_users 
               (username, first_name, last_name, email, mobile_number, password_hash, restaurant_id, role_id, status)
             VALUES (?, ?, ?, ?, ?, ?, ?, 4, 'Active')`,
            [
              uname,
              u.first_name || 'Restaurant',
              u.last_name || 'Owner',
              u.email || `${mob || uname}@aahar.live`,
              mob,
              pHash,
              matchedRid,
            ]
          );
        } else {
          // Keep password_hash and restaurant_id up to date
          await pool.query(
            'UPDATE vaidi_users SET password_hash = ?, restaurant_id = ?, status = "Active" WHERE id = ?',
            [pHash, matchedRid, uRows[0].id]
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
