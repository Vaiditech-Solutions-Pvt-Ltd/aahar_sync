const pool = require('../config/db');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const syncService = require('./syncService');

class AuthService {
  /**
   * Verifies user credentials against AaharIN vaidi_users table with Edge-Relay Fallback.
   * Allows login via username, email, or mobile number.
   */
  async login(identifier, password) {
    if (!identifier || !password) {
      throw new Error('Username/Mobile and Password are required.');
    }

    const cleanId = String(identifier).trim();
    let user = null;

    // 1. Try querying central database (if configured and running)
    try {
      const [rows] = await pool.query(
        `SELECT u.id, u.username, u.first_name, u.last_name, u.email, u.mobile_number, u.password_hash, u.restaurant_id, u.role_id, u.status,
                r.role_name
         FROM vaidi_users u 
         LEFT JOIN vaidi_role_master r ON r.id = u.role_id
         WHERE (u.mobile_number = ? OR u.username = ? OR u.email = ?) AND u.status = 'Active' 
         LIMIT 1`,
        [cleanId, cleanId, cleanId]
      );
      if (rows && rows.length > 0) {
        user = rows[0];
      }
    } catch (err) {
      console.warn('[authService db query error]:', err.message);
    }

    // 2. Edge-to-Cloud Relay Fallback: Check in-memory store from live Local POS snapshots
    if (!user) {
      const edgeRecord = syncService.findAuthUser(cleanId);
      if (edgeRecord && edgeRecord.user) {
        const u = edgeRecord.user;
        user = {
          id: u.id || 9999,
          username: u.username || cleanId,
          first_name: u.first_name || '',
          last_name: u.last_name || '',
          email: u.email || '',
          mobile_number: u.mobile_number || cleanId,
          password_hash: u.password_hash,
          restaurant_id: edgeRecord.restaurantId,
          role_id: u.role_id || 4,
          status: 'Active',
          role_name: u.role_name || 'Restaurant Owner',
          _isEdgeRelay: true,
          _edgePayload: edgeRecord.payload,
        };
      }
    }

    if (!user) {
      throw new Error('Invalid mobile number or username. Account not found.');
    }

    // Enforce role: Only Restaurant Owner (role_id 4) or Admin (role_id 1)
    const isOwner =
      user.role_id === 4 ||
      user.role_id === 1 ||
      String(user.role_name || '').toLowerCase().includes('owner') ||
      String(user.role_name || '').toLowerCase().includes('admin');

    if (!isOwner) {
      throw new Error('Access denied. Only registered Restaurant Owners are authorized to log in.');
    }

    // Verify Password Hash (Handle PHP $2y$ prefix for standard bcryptjs compatibility)
    let hash = user.password_hash || '';
    if (hash.startsWith('$2y$')) {
      hash = '$2a$' + hash.substring(4);
    }

    const isMatch = bcrypt.compareSync(password, hash);
    if (!isMatch) {
      throw new Error('Invalid password. Please enter your correct AaharIN account password.');
    }

    // Fetch accessible restaurants for this user and check Addon Feature status
    let restaurants = [];
    if (user._isEdgeRelay) {
      const restName = user._edgePayload?.restaurant?.name || `Restaurant #${user.restaurant_id}`;
      const restCity = user._edgePayload?.restaurant?.city || '';
      const restPhone = user._edgePayload?.restaurant?.phone || user.mobile_number;
      const isSyncActive = !user._edgePayload?.disabled;

      restaurants = [
        {
          id: user.restaurant_id,
          restaurant_name: restName,
          city: restCity,
          mobile_no: restPhone,
          addon_features: JSON.stringify({ cloud_sync_dashboard: isSyncActive ? 1 : 0 }),
          status: 'Active',
        },
      ];
    } else if (user.restaurant_id) {
      try {
        const [rRows] = await pool.query(
          `SELECT id, restaurant_name, city, mobile_no, addon_features, status 
           FROM vaidi_restaurant_master 
           WHERE id = ?`,
          [user.restaurant_id]
        );
        restaurants = rRows;
      } catch (_) {}
    } else {
      try {
        // If superadmin or unassigned, fetch active restaurants
        const [rRows] = await pool.query(
          `SELECT id, restaurant_name, city, mobile_no, addon_features, status 
           FROM vaidi_restaurant_master 
           ORDER BY id ASC LIMIT 5`
        );
        restaurants = rRows;
      } catch (_) {}
    }

    const primaryRestaurant = restaurants[0] || null;

    // Check Cloud Sync Dashboard Addon Feature for primary restaurant
    let isCloudSyncEnabled = true;
    let cloudSyncDisabledReason = '';

    if (primaryRestaurant) {
      let features = {};
      try {
        features = typeof primaryRestaurant.addon_features === 'string'
          ? JSON.parse(primaryRestaurant.addon_features || '{}')
          : (primaryRestaurant.addon_features || {});
      } catch (_) {
        features = {};
      }

      isCloudSyncEnabled = !primaryRestaurant.disabled && (features.cloud_sync_dashboard === undefined || !!features.cloud_sync_dashboard) && String(primaryRestaurant.status).toLowerCase() === 'active';
      if (!isCloudSyncEnabled) {
        cloudSyncDisabledReason = 'Cloud Sync Dashboard addon is currently disabled in Firm Master.';
      }
    }

    // Generate JWT Token
    const payload = {
      userId: user.id,
      username: user.username,
      name: `${user.first_name || ''} ${user.last_name || ''}`.trim() || user.username,
      email: user.email,
      mobile: user.mobile_number,
      role: user.role_name || 'Restaurant Owner',
      restaurants: restaurants.map((r) => {
        let f = {};
        try {
          f = typeof r.addon_features === 'string' ? JSON.parse(r.addon_features || '{}') : (r.addon_features || {});
        } catch (_) {}
        return {
          id: r.id,
          name: r.restaurant_name,
          city: r.city,
          isCloudSyncEnabled: !r.disabled && (f.cloud_sync_dashboard === undefined || !!f.cloud_sync_dashboard) && String(r.status).toLowerCase() === 'active',
        };
      }),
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

