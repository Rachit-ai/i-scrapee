# ⚡ Instant Scrapee — Browser Data Extractor

[![Manifest V3](https://img.shields.io/badge/Manifest-V3-blue.svg)](https://developer.chrome.com/docs/extensions/mv3/intro/)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](https://opensource.org/licenses/MIT)

**Instant Scrapee** is a zero-code Chrome Extension (Manifest V3) that extracts structured data from any website and exports it into highly organized spreadsheets. By running localized DOM scoring algorithms natively in the browser, it shifts the scraping workflow away from messy manual selectors and instead acts as an automated, intelligent scraping hub.

Whether handling interactive single-page applications (SPAs), massive lazy-loaded feeds, or deep multi-page sets, Instant Scrapee simplifies structured data extraction down to a single click.

---

## 🚀 Key Features

| Feature | Description |
| :--- | :--- |
| **🤖 AI Table Detection** | Automatically scans any webpage's DOM, scores elements based on *area × child uniformity*, and ranks the top 5 tables—no manual CSS selectors needed. |
| **🔄 Multi-Page Crawling** | Includes a click-to-locate target mapping for "Next" buttons, auto-crawling multiple pages with custom delays and limits. |
| **♾️ Infinite Scroll Support** | Masters lazy-loading sites by handling automated scrolling and optional "Show More" interaction prompts. |
| **📊 Live Data Preview** | Displays a real-time, spreadsheet-style preview of your expanding row collection inside a floating window (1180×720px). |
| **📤 Flexible Exporting** | Supports one-click native downloads to standard CSV or Excel XML format, as well as clipboard copying. |
| **📡 Google Sheets Live Stream** | Streams scraping arrays continuously into Google Sheets via custom webhook configurations as new rows crawl through. |
| **🔁 Smart Deduplication** | Automatically evaluates, flattens, and eliminates overlapping data matches across paginated loads. |
| **🧠 Per-Site Config Memory** | Remembers crawl configurations, next buttons, and scroll markers tied to individual hostnames. |
| **🌐 Network Idle Verification** | Uses `chrome.webRequest` hooks to wait for remaining background XHR/fetch calls to complete, ensuring SPA reliability. |
| **⏱️ Dynamic Stop Rules** | Adjust live ceilings on total runtime counters like max page limits, row quotas, and variable delays midway through a crawl. |

---

## 🛠️ Tech Stack

* **Architecture:** Chrome Extension Manifest V3 (Content Scripts, Service Worker background processes)
* **Core Utilities:** Vanilla JavaScript (ES6+), DOM Parsing algorithms, Custom CSS Selector Builder
* **Networking:** `chrome.webRequest` lifecycle management
* **API Gateways:** Google Sheets API Integration via pipeline Webhooks

---

## 📦 Installation & Developer Setup

Because **Instant Scrapee** operates as a developer-centric browser layer, it can be sideloaded natively:

1. **Clone the Repository**
```bash
   git clone [https://github.com/Rachit-ai/instant-scrapee.git](https://github.com/Rachit-ai/instant-scrapee.git)
