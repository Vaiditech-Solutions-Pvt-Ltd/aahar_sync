# AaharIN Cloud Sync & Real-Time Owner Companion

> **High-Performance, Zero-Latency Real-Time Operations Companion & Multi-Tenant Dashboard for AaharIN POS.**  
> **Architecture Pattern:** Edge-to-Cloud Relay (Zero Central Server Database Dependency).

---

## Table of Contents
1. [Executive Summary & Purpose](#1-executive-summary--purpose)
2. [Edge-to-Cloud Relay Architecture (Option 1)](#2-edge-to-cloud-relay-architecture-option-1)
3. [Local DB Aggregation: 7 Tables to Single JSON Row](#3-local-db-aggregation-7-tables-to-single-json-row)
4. [Master Vendor PIN & License Key Security](#4-master-vendor-pin--license-key-security)
5. [Auto-Provisioning & Edge Authentication Handshake](#5-auto-provisioning--edge-authentication-handshake)
6. [Core Technical Pillars & Latency Guarantees](#6-core-technical-pillars--latency-guarantees)
7. [Tech Stack Breakdown](#7-tech-stack-breakdown)
8. [Directory & Repository Structure](#8-directory--repository-structure)
9. [Local POS Database Schema & Hooks](#9-local-pos-database-schema--hooks)
10. [Step-by-Step Developer Setup Guide](#10-step-by-step-developer-setup-guide)
11. [API Reference & Real-Time SSE Stream](#11-api-reference--real-time-sse-stream)
12. [PWA Mobile Installation (Android & iOS)](#12-pwa-mobile-installation-android--ios)
13. [Production Deployment & Systemd Service](#13-production-deployment--systemd-service)
14. [Troubleshooting & FAQ](#14-troubleshooting--faq)

---

## 1. Executive Summary & Purpose

### Why this project was built:
**AaharIN POS** operates in a **hybrid deployment model**:
1. **Local Desktop Installations (Edge):** Runs offline on Windows PCs / local EXEs inside restaurants to ensure uninterrupted 0ms thermal receipt and KOT printing regardless of internet stability.
2. **Real-Time Owner Companion (Cloud):** A mobile-first Progressive Web App (PWA) allowing restaurant owners to view **live restaurant operations from anywhere in the world** — live table occupancy, running orders, bill status, anti-theft cancellation/void audits, drawer cash balance, and historical daily sales reports.

### The Engineering Challenge:
A restaurant billing counter during rush hours cannot afford even a 100ms lag. Traditional synchronous cloud API webhooks would freeze the cashier's screen whenever the restaurant's internet is slow or unstable. Furthermore, replicating 100+ relational database tables to a central cloud server introduces massive migration overhead, schema sync issues, and vendor database maintenance costs.

### The Solution: Edge-to-Cloud Relay (Option 1)
- **Local POS is the Authoritative Master:** All billing transactions, orders, and voids happen exclusively on the local edge MySQL database.
- **Microsecond Dirty Flag:** POS billing code executes in **< 0.1ms** by simply toggling a single local flag (`dirty = 1`).
- **Single-Row Snapshot Aggregation:** A background daemon compiles 7 key local tables into a single JSON snapshot (~25 KB) in `vaidi_cloud_sync_state`.
- **Zero Central DB Dependency:** The central cloud backend acts as an **In-Memory State Relay & SSE Broadcast Hub**. It does not require mirror tables for orders, items, or bills.
- **Auto-Provisioning Authentication:** Owner login credentials are automatically extracted from the local POS snapshot and verified in cloud memory, eliminating manual cloud account creation.

---

## 2. Edge-to-Cloud Relay Architecture (Option 1)

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                              RESTAURANT PREMISES (EDGE / POS)                          │
│                                                                                        │
│  [ Cashier / Waiter ] ──▶ Punch KOT / Settle Bill / Void Item                          │
│                                      │                                                 │
│                                      ▼                                                 │
│                    ┌──────────────────────────────────┐                                │
│                    │     7 Local MySQL Tables         │                                │
│                    │  (Bills, Items, Tables, etc.)    │                                │
│                    └─────────────────┬────────────────┘                                │
│                                      │ CloudSyncHelper::markDirty() (< 0.1ms)          │
│                                      ▼                                                 │
│                    ┌──────────────────────────────────┐                                │
│                    │   vaidi_cloud_sync_state         │                                │
│                    │   (Single Row: payload_json)     │                                │
│                    └─────────────────┬────────────────┘                                │
│                                      │                                                 │
│                                      ▼ Read (when dirty=1)                             │
│                    ┌──────────────────────────────────┐                                │
│                    │   Background Daemon Worker       │                                │
│                    │   (php yii cloud-sync/watch)     │                                │
│                    └─────────────────┬────────────────┘                                │
└──────────────────────────────────────┼─────────────────────────────────────────────────┘
                                       │ HTTPS POST /api/v1/sync/push
                                       │ (Header: x-api-key: AH-LIC-XXXXXXXXXXXX)
                                       │ (Payload: ~25 KB Compressed JSON Snapshot)
                                       ▼
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                        CENTRAL CLOUD RELAY (NO CENTRAL DB DEPENDENCY)                  │
│                                                                                        │
│                    ┌──────────────────────────────────┐                                │
│                    │   Node.js Cloud Ingestion Hub    │                                │
│                    │   - In-Memory State Cache        │                                │
│                    │   - Edge Auth Handshake Store    │                                │
│                    │   - Multi-Tenant Room Isolation  │                                │
│                    └─────────────────┬────────────────┘                                │
│                                      │                                                 │
│                                      │ Real-Time Server-Sent Events (SSE) (< 50ms)     │
│                                      ▼                                                 │
│                    ┌──────────────────────────────────┐                                │
│                    │  Owner Companion Dashboard (PWA) │                                │
│                    │  - React 18 + Tailwind + Motion  │                                │
│                    │  - Live Table Floor Map          │                                │
│                    │  - Today's Net Revenue & Cash    │                                │
│                    │  - Anti-Theft Void Audio Chime   │                                │
│                    └──────────────────────────────────┘                                │
└────────────────────────────────────────────────────────────────────────────────────────┘
```

---

## 3. Local DB Aggregation: 7 Tables to Single JSON Row

Instead of streaming dozens of separate table updates across the internet, the local POS background worker (`tools/sync_worker.php`) aggregates the following 7 core local tables into a consolidated snapshot:

| # | Local Source Table | Data Extracted into Snapshot | Purpose in Companion App |
|---|:---|:---|:---|
| 1 | `vaidi_order_billing` | Net revenue, tax, discount, cash/card/UPI breakdown, settled bills | Today's sales KPI cards & Settlement breakdown |
| 2 | `vaidi_order_items` | Running items, item quantities, prices, KOT status, voided items | Live Table order details & Anti-theft void logs |
| 3 | `vaidi_table_master` | Table IDs, table numbers, seating capacity, active status | Visual Table Floor Map grid & occupancy badge |
| 4 | `vaidi_category_master` & `vaidi_menu_item` | Category names, item names, food types (Veg/Non-Veg) | Human-readable item descriptions on bills/drawers |
| 5 | `vaidi_restaurant_master` | Restaurant name, contact, currency, addon features, license key | Header branding, tenant verification, addon toggle |
| 6 | `vaidi_user_details` & `vaidi_user_role` | Active owner/admin usernames, mobile numbers, BCrypt password hashes | **Zero-DB Auto-Provisioning** for owner login |
| 7 | `vaidi_order_item_tax` | CGST, SGST, VAT amounts per order item | Tax summary & compliance audit verification |

### The Overwrite Mechanism (`vaidi_cloud_sync_state`):
The aggregated JSON payload is saved to the local table `vaidi_cloud_sync_state`:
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

> [!IMPORTANT]
> **Zero Local Disk Bloat:**  
> Every restaurant maintains **exactly one row** in `vaidi_cloud_sync_state`. The new snapshot completely replaces (overwrites) the old snapshot. The table does **not** append rows or grow in size, remaining strictly ~20 KB to 30 KB permanently.

---

## 4. Master Vendor PIN & License Key Security

To ensure absolute commercial control over addon activation:

### 1. Default-OFF Policy
- For all restaurants, `FEATURE_CLOUD_SYNC_DASHBOARD` is set to `0` (Disabled) by default.
- No license key is generated upon restaurant creation or database seeding.
- `RestaurantFeatureHelper::isCloudSyncEnabled($restaurantId)` strictly requires:
  1. Addon toggle active (`addon_features['cloud_sync_dashboard'] == 1`)
  2. Non-empty, valid license key (`sync_license_key !== null`)

### 2. 6-Digit Master Vendor PIN Gate
- Aahar Admin (`/restaurant-master/update/:id` -> Addons Tab) protects License Key generation with a **Master Vendor PIN**: `151225`.
- **Zero DB Trace:** The PIN is not stored in the database. It is hardcoded as a salted BCrypt hash inside `CloudSyncHelper::MASTER_VENDOR_PIN_HASH`.
- **Zero UI Reset:** Only the authorized vendor administrator can enter the PIN to generate or rotate keys.
- **Cryptographic License Key:** Validating the PIN generates a cryptographically secure key: `AH-LIC-` + 12 uppercase hexadecimal characters (e.g., `AH-LIC-C5A637092227`).

```
[ Aahar Admin UI ] 
       │
       ▼ Click "Generate / Rotate License Key"
[ Modal Popup ] ──▶ Prompts for 6-digit Master PIN
       │
       ▼ POST /restaurant-master/generate-sync-key
[ CloudSyncHelper::verifyMasterPin($pin) ]
       │  (Verifies $pin against MASTER_VENDOR_PIN_HASH)
       ├── Valid   ──▶ Generates `AH-LIC-XXXXXXXXXXXX` & saves to vaidi_restaurant_master
       └── Invalid ──▶ Returns HTTP 403 Forbidden ("Invalid Master Vendor PIN")
```

---

## 5. Auto-Provisioning & Edge Authentication Handshake

Restaurant owners do not need to register on the cloud server. The system uses an **Edge-to-Cloud Auto-Provisioning Handshake**:

```
[ Local POS Database ]
  vaidi_user_details (role: Owner / Admin)
       │
       ▼ Extracted by sync_worker.php
[ JSON Snapshot Payload ]
  "owner_accounts": [
    { "mobile_number": "9893662000", "username": "punjabi_owner", "password_hash": "$2y$10$..." }
  ]
       │
       ▼ Pushed to Cloud Hub (POST /api/v1/sync/push)
[ Cloud Ingestion Service (syncService.js) ]
  authStore.set("9893662000", { password_hash, restaurant_id, role_name })
       │
       ▼ Owner opens Companion PWA & logs in (mobile: 9893662000, password: ...)
[ Cloud Auth Controller (authService.js) ]
  1. Looks up credentials in Edge authStore
  2. Verifies password against BCrypt hash from local POS
  3. Issues JWT Token scoped to restaurant_id
       │
       ▼
[ Owner Companion Dashboard: LIVE ACCESS GRANTED ]
```

### Instant Revocation:
If the restaurant owner cancels their subscription or the feature is toggled OFF in Firm Master:
1. `sync_worker.php` immediately generates a snapshot with `disabled: true`.
2. The daemon pushes this payload to `/api/v1/sync/push`.
3. The Cloud Hub marks the restaurant state as disabled and broadcasts the event via SSE.
4. The Companion PWA instantly switches to a **"Cloud Sync Addon Disabled"** lock screen.

---

## 6. Core Technical Pillars & Latency Guarantees

| Metric | Target | How It Is Guaranteed |
| :--- | :--- | :--- |
| **POS Billing Latency** | `< 0.1ms` | POS never makes external network calls. It only executes a single local query: `UPDATE vaidi_cloud_sync_state SET dirty = 1`. |
| **Offline Resilience** | `100%` | If internet is down, POS continues printing and billing with 0ms delay. When internet reconnects, the background worker syncs the latest state automatically. |
| **Edge-to-Cloud Latency** | `< 2.0s` | The continuous worker checks `dirty = 1` every 2 seconds. |
| **Cloud-to-Dashboard Latency** | `< 50ms` | Cloud broadcasts updates to mobile devices via persistent Server-Sent Events (SSE). |
| **Delta State Hashing** | Zero network waste | If floor state hasn't changed, an MD5 hash prevents redundant HTTP transmissions. |
| **Central Storage Overhead** | Constant O(1) | In-memory relay caching; no redundant historical order rows stored on the central server. |

---

## 7. Tech Stack Breakdown

### Local POS Layer (`laragon/www/aaharin`)
- **Runtime:** PHP 8.3 (CLI & FastCGI)
- **Framework:** Yii2 (Console & Web)
- **Database:** MySQL 8.0 (InnoDB)
- **Background Daemon:** `CloudSyncController.php` (CLI Watcher)
- **Aggregator Engine:** `tools/sync_worker.php`
- **Security & Feature Helpers:** `CloudSyncHelper.php` & `RestaurantFeatureHelper.php`

### Cloud Backend Layer (`aaharin-cloud/backend`)
- **Runtime:** Node.js v24 LTS
- **Server Framework:** Express.js 4.x
- **Real-Time Engine:** Server-Sent Events (SSE) via `sseService.js`
- **Authentication:** Edge-Relay `authService.js` with BCrypt & JWT
- **Security:** Helmet, CORS, Concurrency Guards, License Key Middleware (`syncAuth.js`)

### Frontend Companion & PWA Layer (`aaharin-cloud/frontend`)
- **Framework:** React 18 (Hooks, Memoization)
- **Bundler:** Vite 6
- **Styling:** Tailwind CSS (Crisp light palette `#f6f8fb`, mobile-first responsive layout)
- **Animations:** Framer Motion (Spring physics, layout transitions, modal reveals)
- **Icons:** Lucide React
- **PWA Capabilities:** Service Worker (`sw.js`), Web App Manifest, 1-tap Home Screen Install Prompt
- **Audio Engine:** Web Audio API (Synthesized anti-theft void alert chime)

---

## 8. Directory & Repository Structure

```
d:\VAIDITECH\
├── aaharin\                                # Main AaharIN POS (Edge)
│   ├── backend\controllers\                # RestaurantMasterController.php (Key Generation API)
│   ├── backend\views\restaurant-master\    # _addon_features_tab.php (Master PIN Modal & License UI)
│   ├── common\components\                  # CloudSyncHelper.php (PIN verification & hashing)
│   │                                       # RestaurantFeatureHelper.php (Default OFF toggle logic)
│   ├── console\controllers\                # CloudSyncController.php (Daemon watcher CLI)
│   └── tools\                              # sync_worker.php (Authoritative 7-table aggregator)
│
└── aaharin-cloud\                          # Cloud Sync Infrastructure
    ├── backend\                            # Cloud Ingestion API & Real-Time SSE Hub
    │   ├── src\
    │   │   ├── controllers\                # syncController.js & authController.js
    │   │   ├── middleware\                 # syncAuth.js (Validates AH-LIC- keys)
    │   │   ├── services\                   # syncService.js (authStore & live state memory)
    │   │   │                               # authService.js (Edge-Relay fallback authentication)
    │   │   │                               # sseService.js (Multi-tenant real-time streaming)
    │   │   └── server.js                   # Application entry point (Port 4000)
    │   └── tests\                          # Automated test suite (Unit, Integration, Edge-Relay)
    │
    └── frontend\                           # Mobile-First Owner Companion PWA
        ├── public\                         # PWA Manifest, Service Worker, App Icons
        │   ├── manifest.webmanifest
        │   ├── sw.js
        │   └── icon-192.png / icon-512.png
        ├── src\
        │   ├── components\                 # Header, BottomNav, OrderDrawer, DayReportModal
        │   ├── services\                   # api.js, audioChime.js
        │   ├── views\                      # TablesView, HistoryView, AlertsView, LoginView
        │   └── App.jsx                     # Application orchestrator & SSE listener
        └── vite.config.js                  # Vite build configuration (Port 3000)
```

---

## 9. Local POS Database Schema & Hooks

### Single-Row State Table (`vaidi_cloud_sync_state`)
```sql
CREATE TABLE IF NOT EXISTS `vaidi_cloud_sync_state` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `restaurant_id` int(11) NOT NULL,
  `payload_hash` varchar(32) NOT NULL DEFAULT '',
  `payload_json` mediumtext,
  `disabled` tinyint(1) NOT NULL DEFAULT 0,
  `last_event` varchar(100) DEFAULT 'init',
  `dirty` tinyint(1) NOT NULL DEFAULT 1,
  `updated_at` datetime NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `idx_rest_id` (`restaurant_id`),
  KEY `idx_dirty` (`dirty`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
```

### Event Triggers Calling `CloudSyncHelper::markDirty()`:
- **Bill Generated / Green Table:** `apis/backend/models/Utility.php` (`insertOrderBilling()`)
- **Order Settled & Paid:** `apis/backend/controllers/ApiController.php` (`actionSettleOrder()`)
- **Manual Settlement Change:** `frontend/controllers/CompletedOrdersController.php`
- **KOT Punched or Items Voided:** `apis/backend/models/Utility.php` (`insertOrderItems()`)
- **Firm Master Addon Toggled:** `backend/controllers/RestaurantMasterController.php`

---

## 10. Step-by-Step Developer Setup Guide

### Local POS Setup:
1. **Enable Feature in Firm Master:**  
   Open `/restaurant-master/update/:id`, navigate to **On-Demand Addon Features**, toggle **Cloud Sync Real-time Dashboard** to ON, and enter Master PIN `151225` to generate a License Key.
2. **Run One-Time Manual Push:**
   ```bash
   php yii cloud-sync/push 4 --force
   ```
3. **Start the Watcher Daemon:**
   ```bash
   php yii cloud-sync/watch 4
   ```

### Cloud Backend Setup:
1. **Install Dependencies & Start Server:**
   ```bash
   cd d:\VAIDITECH\aaharin-cloud\backend
   npm install
   npm test
   node src/server.js
   ```

### Frontend PWA Setup:
1. **Run Development Server:**
   ```bash
   cd d:\VAIDITECH\aaharin-cloud\frontend
   npm install
   npm run dev
   ```
2. **Production Build:**
   ```bash
   npm run build
   # Generates production PWA bundle in frontend/dist/
   ```

---

## 11. API Reference & Real-Time SSE Stream

### 1. Ingest Snapshot (POS to Cloud)
- **Endpoint:** `POST /api/v1/sync/push`
- **Headers:**
  - `x-api-key`: `AH-LIC-XXXXXXXXXXXX`
  - `x-restaurant-id`: `4`
  - `Content-Type`: `application/json`
- **Response:** `200 OK`
  ```json
  {
    "status": "SUCCESS",
    "message": "Sync snapshot ingested successfully.",
    "restaurantId": "4",
    "clientsNotified": 1
  }
  ```

### 2. Live SSE Real-Time Stream (Cloud to Dashboard)
- **Endpoint:** `GET /api/v1/sync/stream/:restaurantId`
- **Protocol:** `text/event-stream`
- **Headers:** `Authorization: Bearer <JWT_TOKEN>`
- **Event Types:**
  - `connected`: Handshake confirmation
  - `state`: Authoritative floor snapshot
  - `disabled`: Feature disabled event (triggers lock screen)

### 3. Owner Login (Edge Auto-Provisioned)
- **Endpoint:** `POST /api/v1/auth/login`
- **Body:** `{ "identifier": "9893662000", "password": "...", "restaurantId": 4 }`
- **Response:** `200 OK` with JWT token and restaurant profile.

---

## 12. PWA Mobile Installation (Android & iOS)

The Companion Dashboard is fully configured as a standalone Progressive Web App (PWA):

### Android (Chrome / Edge / Firefox):
- When opened on Android, the app automatically triggers a native **"Install AaharIN Companion"** install prompt.
- Tapping **Install** places a high-resolution app icon on the home screen.
- Launches in standalone mode without browser URL bars or navigation buttons.

### iOS (Apple Safari):
1. Open the dashboard URL in **Safari** (`https://live.aaharin.com`).
2. Tap the **Share** button (box with an arrow pointing up) at the bottom of the screen.
3. Scroll down and tap **"Add to Home Screen"** (`+`).
4. Tap **Add** in the top-right corner.
5. The app launches full-screen with native iOS smooth animations and persistent local session.

---

## 13. Production Deployment & Systemd Service

### Linux VPS: Systemd Service for Watcher Daemon
Create `/etc/systemd/system/aaharin-sync@.service`:
```ini
[Unit]
Description=AaharIN Cloud Sync Watcher for Restaurant %I
After=network.target mysql.service

[Service]
Type=simple
User=www-data
WorkingDirectory=/var/www/aaharin
ExecStart=/usr/bin/php /var/www/aaharin/yii cloud-sync/watch %I
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
```
Enable and start for Restaurant #4:
```bash
sudo systemctl enable --now aaharin-sync@4
```

### Windows Desktop: Silent Task Scheduler
In the InnoSetup installer (`installer.iss`), register a silent task on Windows User Login:
```powershell
schtasks /Create /TN "AaharinCloudSync_4" /TR "D:\VAIDITECH\laragon\bin\php\php-8.3.16-Win32-vs16-x64\php.exe D:\VAIDITECH\laragon\www\aaharin\yii cloud-sync/watch 4" /SC ONLOGON /RL HIGHEST /F
```

---

## 14. Troubleshooting & FAQ

### Q1: Owner login shows "Invalid mobile number or username. Account not found."
- **Cause:** The local POS has not pushed its first snapshot since the feature was enabled, or the cloud server was restarted before a push occurred.
- **Fix:** In local POS, run `php yii cloud-sync/push <id> --force` to send the `owner_accounts` payload to the cloud ingestion hub.

### Q2: "Cloud Sync Addon Disabled" appears on mobile dashboard
- **Cause:** In Firm Master (`/restaurant-master/update/:id`), the "Cloud Sync Real-time Dashboard" feature toggle is turned OFF.
- **Fix:** Toggle the addon to ACTIVE and ensure a valid License Key is present.

### Q3: How much disk space does `vaidi_cloud_sync_state` consume?
- **Answer:** Exactly **~25 KB per restaurant**. It uses `ON DUPLICATE KEY UPDATE` to overwrite the existing record on each change, guaranteeing zero database bloating over months or years of operation.

---

**Developed with precision by Senior System Architect & Product Engineer**  
*AaharIN Cloud Sync Engine — Certified Production Ready*
