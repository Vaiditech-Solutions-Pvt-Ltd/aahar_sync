# AaharIN Edge-to-Cloud Relay Architecture Specification

## Architecture Overview (Option 1: Zero Central Database Dependency)

In this architecture, the local POS database serves as the single source of truth. The central cloud server functions purely as an in-memory relay and real-time streaming hub (SSE), requiring zero replica database tables on the cloud server.

```mermaid
flowchart TD
    subgraph Edge ["Edge POS (Local Windows PC)"]
        T1[vaidi_order_billing]
        T2[vaidi_order_items]
        T3[vaidi_table_master]
        T4[vaidi_category_master & vaidi_menu_item]
        T5[vaidi_restaurant_master]
        T6[vaidi_user_details & vaidi_user_role]
        T7[vaidi_order_item_tax]
        
        T1 & T2 & T3 & T4 & T5 & T6 & T7 -->|Extract & Aggregate| Worker[sync_worker.php]
        Worker -->|Overwrite JSON Payload| StateTable["vaidi_cloud_sync_state<br/>(Single Row ~25KB)"]
        StateTable -->|Read when dirty=1| Daemon["CLI Watcher<br/>(php yii cloud-sync/watch)"]
    end

    subgraph Security ["Security & Licensing Gate"]
        PIN["Master Vendor PIN: 151225<br/>(BCrypt Hash in Code)"]
        LIC["License Key: AH-LIC-XXXXXXXXXXXX"]
        PIN --> LIC
    end

    Daemon -->|HTTPS POST + License Key| RelayHub

    subgraph Cloud ["Central Cloud Hub (Node.js)"]
        RelayHub["POST /api/v1/sync/push"]
        AuthStore["In-Memory Auth Store<br/>(owner_accounts)"]
        StateStore["In-Memory Live State Cache"]
        SSEService["Server-Sent Events Hub<br/>(/api/v1/sync/stream/:id)"]
        
        RelayHub --> AuthStore
        RelayHub --> StateStore
        StateStore --> SSEService
    end

    subgraph Client ["Owner Mobile Companion (PWA)"]
        MobilePWA["React 18 PWA<br/>(Android / iOS)"]
        SSEService -->|Real-Time State Push < 50ms| MobilePWA
        MobilePWA -->|Login Mobile & Password| AuthStore
    end
```

---

## 1. Local Storage Guarantee (Single Row Overwrite)

- **Table:** `vaidi_cloud_sync_state`
- **Query:**
  ```sql
  INSERT INTO vaidi_cloud_sync_state 
      (restaurant_id, payload_hash, payload_json, disabled, last_event, dirty, updated_at)
  VALUES 
      (:rid, :hash, :json, :disabled, :event, 0, NOW())
  ON DUPLICATE KEY UPDATE 
      payload_hash = VALUES(payload_hash),
      payload_json = VALUES(payload_json),
      disabled     = VALUES(disabled),
      last_event   = VALUES(last_event),
      dirty        = 0,
      updated_at   = NOW();
  ```
- **Storage Profile:**
  - Rows per restaurant: Strictly **1**.
  - Average JSON payload size: **18 KB - 28 KB**.
  - Storage growth over time: **0% (O(1) constant storage)**.

---

## 2. Seven Source Tables Aggregated

1. `vaidi_order_billing`: Today's revenue, settled bills, payment mode split (Cash/Card/UPI/Due).
2. `vaidi_order_items`: Running table orders, KOT items, quantities, rates, and voided item records.
3. `vaidi_table_master`: Table IDs, labels, seating capacity, active/inactive floor maps.
4. `vaidi_category_master` & `vaidi_menu_item`: Item names, categories, food types (Veg/Non-Veg).
5. `vaidi_restaurant_master`: Restaurant title, contact, addon flags, license keys.
6. `vaidi_user_details` & `vaidi_user_role`: Owner and Admin accounts with hashed credentials for auto-provisioning.
7. `vaidi_order_item_tax`: Detailed item tax calculation.

---

## 3. License Generation & Master PIN Security

- **Vendor PIN:** `151225`
- **PIN Verification:** Handled strictly via BCrypt hash comparison in `CloudSyncHelper::verifyMasterPin($pin)`.
- **License Key Format:** `AH-LIC-` followed by 12 uppercase hexadecimal characters.
- **Default State:** Disabled (`0`) for all restaurants until explicitly unlocked by the vendor with the Master PIN.

---

## 4. Edge-to-Cloud Auto-Provisioning

- **Mechanism:** On every snapshot push, `sync_worker.php` includes an `owner_accounts` array containing `mobile_number`, `username`, and `password_hash` for users with role Owner/Admin.
- **Verification:** When an owner signs in on the companion PWA, the cloud `authService.js` validates their password directly against the local POS BCrypt hash.
- **Result:** No manual database registration or user sync commands are required on the central server.
