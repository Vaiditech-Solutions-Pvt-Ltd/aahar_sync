const pool = require('../config/db');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const syncService = require('./syncService');

class AuthService {
  /**
   * Verifies user credentials against AaharIN vaidi_users table and Edge-Relay Snapshots.
   * Supports:
   *  - Multiple owners per restaurant
   *  - Single owner (same mobile/username/email) managing multiple restaurants/outlets
   */
  async login(identifier, password) {
    if (!identifier || !password) {
      throw new Error('Username/Mobile and Password are required.');
    }

    const cleanId = String(identifier).trim();
    const candidatesByRid = new Map();
    const unassignedCandidates = [];

    // 1. Collect all matching active accounts from central database (no LIMIT 1 so multi-outlet rows are included)
    try {
      const [rows] = await pool.query(
        `SELECT u.id, u.username, u.first_name, u.last_name, u.email, u.mobile_number, u.password_hash, u.restaurant_id, u.role_id, u.status,
                r.role_name
         FROM vaidi_users u 
         LEFT JOIN vaidi_role_master r ON r.id = u.role_id
         WHERE (u.mobile_number = ? OR u.username = ? OR u.email = ?) AND u.status = 'Active'`,
        [cleanId, cleanId, cleanId]
      );
      if (Array.isArray(rows)) {
        for (const row of rows) {
          if (row.restaurant_id) {
            const ridKey = String(row.restaurant_id);
            if (!candidatesByRid.has(ridKey)) {
              candidatesByRid.set(ridKey, row);
            }
          } else {
            unassignedCandidates.push(row);
          }
        }
      }
    } catch (err) {
      console.warn('[authService db query error]:', err.message);
    }

    // 2. Collect all matching accounts from Edge-to-Cloud Relay memory (authoritative per-outlet snapshots)
    const edgeRecords = syncService.findAuthUsers(cleanId);
    for (const edgeRecord of edgeRecords) {
      if (!edgeRecord || !edgeRecord.user) continue;
      const u = edgeRecord.user;
      const ridKey = String(edgeRecord.restaurantId);
      const existing = candidatesByRid.get(ridKey);
      candidatesByRid.set(ridKey, {
        id: u.id || existing?.id || 9999,
        username: u.username || existing?.username || cleanId,
        first_name: u.first_name || existing?.first_name || '',
        last_name: u.last_name || existing?.last_name || '',
        email: u.email || existing?.email || '',
        mobile_number: u.mobile_number || existing?.mobile_number || cleanId,
        password_hash: u.password_hash || existing?.password_hash || '',
        restaurant_id: edgeRecord.restaurantId,
        role_id: u.role_id || existing?.role_id || 4,
        status: 'Active',
        role_name: u.role_name || existing?.role_name || 'Restaurant Owner',
        _isEdgeRelay: true,
        _edgePayload: edgeRecord.payload,
      });
    }

    const allCandidates = [...candidatesByRid.values(), ...unassignedCandidates];
    if (allCandidates.length === 0) {
      throw new Error('Invalid mobile number or username. Account not found.');
    }

    // 3. Verify password and owner/admin role across every candidate outlet
    let hasAuthorizedRole = false;
    const verifiedUsers = [];

    for (const cand of allCandidates) {
      const isOwner =
        cand.role_id === 4 ||
        cand.role_id === 1 ||
        String(cand.role_name || '').toLowerCase().includes('owner') ||
        String(cand.role_name || '').toLowerCase().includes('admin');

      if (!isOwner) {
        continue;
      }
      hasAuthorizedRole = true;

      let hash = cand.password_hash || '';
      if (hash.startsWith('$2y$')) {
        hash = '$2a$' + hash.substring(4);
      }
      if (!hash) {
        continue;
      }

      if (bcrypt.compareSync(password, hash)) {
        verifiedUsers.push(cand);
      }
    }

    if (!hasAuthorizedRole) {
      throw new Error('Access denied. Only registered Restaurant Owners are authorized to log in.');
    }

    if (verifiedUsers.length === 0) {
      throw new Error('Invalid password. Please enter your correct AaharIN account password.');
    }

    const primaryUser = verifiedUsers[0];

    // 4. Build deduplicated list of ALL accessible restaurants for verified accounts
    const restaurantMap = new Map();

    const addRestaurantRecord = (r) => {
      if (!r || !r.id) return;
      const key = String(r.id);
      const liveState = syncService.getLatestState(r.id);
      const livePayload = liveState?.payload;

      let features = {};
      try {
        features = typeof r.addon_features === 'string'
          ? JSON.parse(r.addon_features || '{}')
          : (r.addon_features || {});
      } catch (_) {}

      const hasLicenseKey = Boolean(
        (livePayload?.sync_license_key && String(livePayload.sync_license_key).trim()) ||
        (r.sync_license_key && String(r.sync_license_key).trim())
      );

      const disabledByLive = livePayload ? Boolean(livePayload.disabled) : Boolean(r.disabled);
      const isEnabled = livePayload
        ? (!livePayload.disabled && hasLicenseKey)
        : (!disabledByLive && Boolean(features.cloud_sync_dashboard) && hasLicenseKey && String(r.status || 'Active').toLowerCase() === 'active');

      // Prefer live edge info when available; do not downgrade an active edge entry with a stale DB row
      if (!restaurantMap.has(key) || r._fromEdge) {
        restaurantMap.set(key, {
          id: parseInt(r.id, 10),
          restaurant_name: livePayload?.restaurant?.name || r.restaurant_name || `Restaurant #${r.id}`,
          city: livePayload?.restaurant?.city || r.city || '',
          mobile_no: livePayload?.restaurant?.phone || r.mobile_no || primaryUser.mobile_number,
          addon_features: JSON.stringify({ cloud_sync_dashboard: isEnabled ? 1 : 0 }),
          sync_license_key: livePayload?.sync_license_key || r.sync_license_key || '',
          status: r.status || 'Active',
          disabled: !isEnabled,
          isCloudSyncEnabled: isEnabled,
        });
      }
    };

    const dbRestaurantIds = [];
    for (const vu of verifiedUsers) {
      if (vu._isEdgeRelay && vu._edgePayload) {
        addRestaurantRecord({
          id: vu.restaurant_id,
          restaurant_name: vu._edgePayload?.restaurant?.name || `Restaurant #${vu.restaurant_id}`,
          city: vu._edgePayload?.restaurant?.city || '',
          mobile_no: vu._edgePayload?.restaurant?.phone || vu.mobile_number,
          sync_license_key: vu._edgePayload?.sync_license_key || '',
          disabled: Boolean(vu._edgePayload?.disabled),
          status: 'Active',
          _fromEdge: true,
        });
      } else if (vu.restaurant_id) {
        dbRestaurantIds.push(vu.restaurant_id);
      }
    }

    if (dbRestaurantIds.length > 0) {
      try {
        const placeholders = dbRestaurantIds.map(() => '?').join(',');
        const [rRows] = await pool.query(
          `SELECT id, restaurant_name, city, mobile_no, addon_features, sync_license_key, status 
           FROM vaidi_restaurant_master 
           WHERE id IN (${placeholders})`,
          dbRestaurantIds
        );
        for (const r of rRows) {
          addRestaurantRecord(r);
        }
      } catch (_) {}
    }

    // Superadmin or unassigned DB user: include active outlets from DB and live edge memory
    if (verifiedUsers.some((vu) => !vu.restaurant_id || vu.role_id === 1)) {
      try {
        const [rRows] = await pool.query(
          `SELECT id, restaurant_name, city, mobile_no, addon_features, sync_license_key, status 
           FROM vaidi_restaurant_master 
           WHERE status = 'Active'
           ORDER BY id ASC LIMIT 25`
        );
        for (const r of rRows) {
          addRestaurantRecord(r);
        }
      } catch (_) {}

      for (const [k, stateRec] of syncService.liveStore.entries()) {
        if (/^\d+$/.test(String(k)) && stateRec?.payload) {
          addRestaurantRecord({
            id: stateRec.restaurantId,
            restaurant_name: stateRec.payload?.restaurant?.name || `Restaurant #${stateRec.restaurantId}`,
            city: stateRec.payload?.restaurant?.city || '',
            mobile_no: stateRec.payload?.restaurant?.phone || primaryUser.mobile_number,
            sync_license_key: stateRec.payload?.sync_license_key || stateRec.licenseKey || '',
            disabled: Boolean(stateRec.payload?.disabled),
            status: 'Active',
            _fromEdge: true,
          });
        }
      }
    }

    // Filter strictly to outlets that have Cloud Sync enabled in Firm Master.
    // Only if ZERO outlets have Cloud Sync enabled, expose the first disabled outlet so the lock screen renders.
    const allAccessible = Array.from(restaurantMap.values()).sort((a, b) => a.id - b.id);
    const enabledOnly = allAccessible.filter((r) => r.isCloudSyncEnabled);
    const restaurants = enabledOnly.length > 0 ? enabledOnly : allAccessible.slice(0, 1);

    const primaryRestaurant = restaurants[0] || null;
    const isCloudSyncEnabled = primaryRestaurant ? primaryRestaurant.isCloudSyncEnabled : true;
    const cloudSyncDisabledReason = isCloudSyncEnabled
      ? ''
      : 'Cloud Sync Dashboard addon is currently disabled in Firm Master.';

    // Generate JWT Token
    const payload = {
      userId: primaryUser.id,
      username: primaryUser.username,
      name: `${primaryUser.first_name || ''} ${primaryUser.last_name || ''}`.trim() || primaryUser.username,
      email: primaryUser.email,
      mobile: primaryUser.mobile_number,
      role: primaryUser.role_name || 'Restaurant Owner',
      restaurants: restaurants.map((r) => ({
        id: r.id,
        name: r.restaurant_name,
        city: r.city,
        isCloudSyncEnabled: r.isCloudSyncEnabled,
      })),
      primaryRestaurantId: primaryRestaurant?.id || null,
      isCloudSyncEnabled,
      cloudSyncDisabledReason,
    };

    const token = jwt.sign(payload, process.env.JWT_SECRET || 'aaharin_default_secret', {
      expiresIn: process.env.JWT_EXPIRES_IN || '30d',
    });

    return {
      token,
      user: payload,
    };
  }
}

module.exports = new AuthService();

