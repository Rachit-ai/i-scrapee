
(() => {
  const $ = (id) => document.getElementById(id);

  function getParam(name) {
    const params = new URLSearchParams(window.location.search);
    return params.get(name);
  }

  const TAB_ID = Number.parseInt(getParam("tabId") || "0", 10);
  const TAB_URL = getParam("url") || "";

  // Keep the port (background may rely on it)
  chrome.runtime.connect({ name: "scrapee-popup-" + TAB_ID });

  const state = {
    data: [],
    pages: 0,
    lastRows: 0,
    startTime: null,
    scraping: false,
    gettingNext: false,
    tableSelector: null,
    nextSelector: null,
    showMoreSelector: null,
    consecutiveZeroPages: 0,
    hostName: "",
    configName: "",
    lastSignature: null,
    config: {
      crawlDelay: 1000,
      maxWait: 20000,
      infiniteScroll: false,
      useShowMore: false,
      maxPages: 0, // 0 = unlimited
      maxRows: 0, // 0 = unlimited
      webhookUrl: "",
      liveAppend: false,
    },
  };

  // ---------- helpers ----------
  function getHostname(url) {
    try {
      const h = new URL(url).hostname.split(".");
      return h[0] === "www" ? h[1] : h[0];
    } catch {
      return "scrapee";
    }
  }
  function fileNameBase() {
    return getHostname(TAB_URL) || "scrapee";
  }
  function saveConfig() {
    localStorage.setItem(state.configName, JSON.stringify(state.config));
  }
  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  async function ensureContentScript(tabId) {
    // 1) Ping existing content script
    const pingOk = await new Promise((resolve) => {
      chrome.tabs.sendMessage(tabId, { action: "__ping__" }, (resp) => {
        if (chrome.runtime.lastError) return resolve(false);
        resolve(!!(resp && resp.ok));
      });
    });
    if (pingOk) return true;

    // 2) Inject content script if it isn't present (common when tab was open before extension load)
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ["onload.js"],
      });
    } catch {
      return false;
    }

    // 3) Ping again
    const pingOk2 = await new Promise((resolve) => {
      chrome.tabs.sendMessage(tabId, { action: "__ping__" }, (resp) => {
        if (chrome.runtime.lastError) return resolve(false);
        resolve(!!(resp && resp.ok));
      });
    });
    return pingOk2;
  }

  async function sendToTab(msg) {
    const ok = await ensureContentScript(TAB_ID);
    if (!ok) throw new Error("Content script not available in this tab. Refresh the page and try again.");
    return await new Promise((resolve, reject) => {
      chrome.tabs.sendMessage(TAB_ID, msg, (resp) => {
        if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
        resolve(resp);
      });
    });
  }

  function showMsg(text, id) {
    const el = $(id);
    if (!el) return;
    if (!text) {
      el.style.display = "none";
      el.textContent = "";
      return;
    }
    el.style.display = "";
    el.textContent = text;
  }

  function setStatus(text, type) {
    if (!text) {
      $("statusStrip").style.display = "none";
      return;
    }
    $("statusStrip").style.display = "";
    $("statusMsg").textContent = text;
    $("statusDot").className = "dot " + (type || "");
  }

  function setProgress(pct) {
    $("progressWrap").style.display = "";
    $("progressBar").style.width = Math.min(pct, 100) + "%";
  }

  function updateStats() {
    const elapsed = state.startTime ? Math.round((Date.now() - state.startTime) / 1000) : 0;
    $("statPages").textContent = String(state.pages);
    $("statRows").textContent = String(state.data.length);
    $("statLastPage").textContent = String(state.lastRows);
    $("statTime").textContent = elapsed + "s";
  }

  function processColumns(rawRows, contextRows) {
    const context = contextRows || rawRows;
    if (!context.length) return { fields: [], data: [] };

    const colCounts = {};
    for (const row of context) {
      for (const k of Object.keys(row)) colCounts[k] = (colCounts[k] || 0) + 1;
    }

    const displayGroups = {}; // displayName -> [rawKeys]

    for (const rawKey of Object.keys(colCounts)) {
      const parts = rawKey.split(" ");
      const path = parts[0];
      const attr = parts[1];
      const nodeParts = path.split("/").filter(Boolean).reverse();
      let display = "";
      for (const np of nodeParts) {
        const cls = np.split(".").slice(1);
        if (cls.length) {
          display = cls.join(" ");
          break;
        }
      }
      if (!display) display = nodeParts[0] || rawKey;
      if (attr) display += " " + attr;

      let base = display;
      let idx = 1;
      while (displayGroups[display] && !displayGroups[display].includes(rawKey)) {
        idx++;
        display = base + " " + idx;
      }
      if (!displayGroups[display]) displayGroups[display] = [];
      displayGroups[display].push(rawKey);
    }

    const totalRows = context.length;
    const fields = Object.keys(displayGroups).filter((d) => {
      return context.filter((r) => displayGroups[d].some((k) => k in r)).length >= 0.15 * totalRows;
    });

    // Dedup by selected columns
    const seen = new Set();
    const deduped = [];
    for (const row of rawRows) {
      const key = JSON.stringify(fields.map((d) => displayGroups[d].map((k) => row[k] || "").join("|")));
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(row);
    }

    const data = deduped.map((row) =>
      fields.map((d) => {
        for (const k of displayGroups[d]) if (k in row) return row[k];
        return "";
      }),
    );

    return { fields, data };
  }

  function renderTablePreview() {
    const wrap = $("hot");
    const { fields, data } = processColumns(state.data);
    const preview = data.slice(0, 2000);

    if (!preview.length) {
      wrap.innerHTML = '<div style="padding:24px;color:#9CA3AF;font-size:13px;">No data yet — detect a table to begin.</div>';
      return;
    }

    const table = document.createElement("table");
    table.style.width = "100%";
    table.style.borderCollapse = "collapse";
    table.style.fontSize = "12px";
    table.style.background = "white";

    const thead = document.createElement("thead");
    const trh = document.createElement("tr");
    for (const f of fields) {
      const th = document.createElement("th");
      th.textContent = f;
      th.style.position = "sticky";
      th.style.top = "0";
      th.style.background = "#0b1220";
      th.style.color = "#F9FAFB";
      th.style.textAlign = "left";
      th.style.padding = "8px";
      th.style.borderBottom = "1px solid rgba(255,255,255,.08)";
      trh.appendChild(th);
    }
    thead.appendChild(trh);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    for (const row of preview) {
      const tr = document.createElement("tr");
      for (const cell of row) {
        const td = document.createElement("td");
        td.textContent = cell == null ? "" : String(cell);
        td.style.padding = "6px 8px";
        td.style.borderBottom = "1px solid rgba(0,0,0,.06)";
        td.style.color = "#111827";
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);

    wrap.innerHTML = "";
    wrap.appendChild(table);
  }

  // Wait until the tab's network becomes quiet (webRequest-based).
  // This makes pagination scraping reliable for SPAs/XHR tables.
  function waitForNetworkIdle(tabId, timeoutMs, quietMs) {
    const timeout = Math.max(0, timeoutMs || 20000);
    const quiet = Math.max(250, quietMs || 800);
    const inflight = new Set();
    let lastActivity = Date.now();
    let done = false;

    const filter = {
      urls: ["<all_urls>"],
      tabId,
      types: [
        "main_frame",
        "sub_frame",
        "stylesheet",
        "script",
        "font",
        "object",
        "xmlhttprequest",
        "other",
      ],
    };

    const onBefore = (details) => {
      inflight.add(details.requestId);
      lastActivity = Date.now();
    };
    const onDone = (details) => {
      inflight.delete(details.requestId);
      lastActivity = Date.now();
    };

    const cleanup = () => {
      try { chrome.webRequest.onBeforeRequest.removeListener(onBefore); } catch {}
      try { chrome.webRequest.onCompleted.removeListener(onDone); } catch {}
      try { chrome.webRequest.onErrorOccurred.removeListener(onDone); } catch {}
    };

    return new Promise((resolve) => {
      const finish = () => {
        if (done) return;
        done = true;
        cleanup();
        resolve(true);
      };

      chrome.webRequest.onBeforeRequest.addListener(onBefore, filter);
      chrome.webRequest.onCompleted.addListener(onDone, filter);
      chrome.webRequest.onErrorOccurred.addListener(onDone, filter);

      const start = Date.now();
      const tick = () => {
        if (done) return;
        const now = Date.now();
        if (now - start >= timeout) return finish();
        if (inflight.size === 0 && now - lastActivity >= quiet) return finish();
        setTimeout(tick, 150);
      };
      tick();
    });
  }

  function appendData(newRows) {
    const added = [];
    const existing = new Set(state.data.map((r) => JSON.stringify(r)));
    for (const row of newRows) {
      const k = JSON.stringify(row);
      if (existing.has(k)) continue;
      existing.add(k);
      state.data.push(row);
      added.push(row);
    }
    return added;
  }

  async function sendToGoogleSheet(addedRows, isInitial = false) {
    if (!state.config.liveAppend || !state.config.webhookUrl || addedRows.length === 0) return;
    try {
      const { fields, data } = processColumns(addedRows, state.data);
      await fetch(state.config.webhookUrl, {
        method: "POST",
        mode: "no-cors", // allows sending without preflight, but we can't read response
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fields: fields,
          data: data,
          isInitial: isInitial
        })
      });
    } catch (e) {
      console.error("Failed to send to Google Sheet", e);
    }
  }

  function showError(text) {
    $("wait").style.display = "none";
    $("app").style.display = "";
    showMsg(text, "error");
    setStatus(text, "error");
  }

  function initSession(resp) {
    if (!resp || !resp.tableSelector) {
      showError("No data found on this page.");
      return;
    }

    state.tableSelector = resp.tableSelector;
    state.hostName = resp.hostname || getHostname(TAB_URL);
    state.configName = state.hostName + "-scrapee-config";
    state.config = JSON.parse(localStorage.getItem(state.configName) || "null") || {
      crawlDelay: 1000,
      maxWait: 20000,
      infiniteScroll: false,
      useShowMore: false,
      maxPages: 0,
      maxRows: 0,
      webhookUrl: "",
      liveAppend: false,
    };

    $("crawlDelay").value = String(state.config.crawlDelay / 1000);
    $("maxWait").value = String(state.config.maxWait / 1000);
    $("infiniteScroll").checked = !!state.config.infiniteScroll;
    $("useShowMore").checked = !!state.config.useShowMore;
    $("maxPages").value = String(state.config.maxPages || 0);
    $("maxRows").value = String(state.config.maxRows || 0);
    $("webhookUrl").value = state.config.webhookUrl || "";
    $("liveAppend").checked = !!state.config.liveAppend;

    if (state.config.infiniteScroll) {
      $("nextButton").style.display = "none";
      $("showMoreContainer").style.display = "block";
      $("locateShowMore").style.display = state.config.useShowMore ? "block" : "none";
      
      const savedShowMore = localStorage.getItem("scrapeeShowMore:" + state.hostName);
      if (savedShowMore) state.showMoreSelector = savedShowMore;

      if (state.config.useShowMore && !state.showMoreSelector) {
        $("startScraping").style.display = "none";
      } else {
        $("startScraping").style.display = "";
      }
    } else {
      $("showMoreContainer").style.display = "none";
    }

    setStatus("Loading table data...", "");
    sendToTab({ action: "getTableData" }).then((r) => {
      if (!r || r.error) {
        showError(r ? r.error : "Failed to read table.");
        return;
      }
      state.data = r.data || [];
      state.pages = 1;
      state.lastRows = state.data.length;
      state.lastSignature = r.signature || JSON.stringify(state.data);
      state.startTime = Date.now();

      $("wait").style.display = "none";
      $("app").style.display = "";
      renderTablePreview();
      updateStats();
      setStatus(`Ready — ${state.data.length} rows detected.`, "done");
      setProgress(0);

      // Send initial data to sheet
      sendToGoogleSheet(state.data, true);

      const savedNext = localStorage.getItem("scrapeeNext:" + state.hostName);
      if (!state.config.infiniteScroll && savedNext) {
        state.nextSelector = savedNext;
        sendToTab({ action: "markNextButton", selector: savedNext })
          .then((res) => {
            if (res && !res.error) $("startScraping").style.display = "";
          })
          .catch(() => {});
      } else if (!state.config.infiniteScroll) {
        $("nextButton").style.display = "";
      }

      const savedShowMore = localStorage.getItem("scrapeeShowMore:" + state.hostName);
      if (savedShowMore) {
        state.showMoreSelector = savedShowMore;
        if (state.config.infiniteScroll && state.config.useShowMore) {
          sendToTab({ action: "markNextButton", selector: savedShowMore }).catch(() => {});
        }
      }
    }).catch((e) => showError(e.message || "Failed to connect to tab."));
  }

  function stopCrawl() {
    state.scraping = false;
    $("startScraping").style.display = "";
    $("stopScraping").style.display = "none";
    if ($("finished").style.display === "none" && $("error").style.display === "none") {
      setStatus(`Done — ${state.data.length} rows from ${state.pages} pages.`, "done");
    }
  }

  function shouldStopNow() {
    if (state.config.maxPages && state.pages >= state.config.maxPages) {
      showMsg(`Reached max pages (${state.config.maxPages}).`, "finished");
      return true;
    }
    if (state.config.maxRows && state.data.length >= state.config.maxRows) {
      showMsg(`Reached max rows (${state.config.maxRows}).`, "finished");
      return true;
    }
    return false;
  }

  async function crawlLoop() {
    if (!state.scraping) return;

    const minDelay = state.config.crawlDelay;
    const maxWait = state.config.maxWait;

    if (state.config.infiniteScroll) {
      sendToTab({ action: "scrollDown", selector: state.tableSelector }).then(async (r) => {
        if (!r || r.error) {
          showMsg(r ? r.error : "Scroll failed.", "error");
          stopCrawl();
          return;
        }
        await sleep(minDelay);

        if (state.config.useShowMore && state.showMoreSelector) {
          setStatus(`Clicking "Show More" button...`, "active");
          await sendToTab({ action: "clickNext", selector: state.showMoreSelector }).catch(() => null);
          await sleep(minDelay);
        }

        sendToTab({ action: "getTableData", selector: state.tableSelector }).then((res) => {
          if (!res || res.error) {
            stopCrawl();
            return;
          }
          // Keep selector fresh across rerenders/pages
          if (res.tableSelector) state.tableSelector = res.tableSelector;
          
          const prevCount = state.data.length;
          const added = appendData(res.data || []);
          const newAdded = state.data.length - prevCount;
          
          if (added.length > 0) {
            sendToGoogleSheet(added, false);
            state.consecutiveZeroPages = 0;
          } else {
            state.consecutiveZeroPages++;
          }
          
          state.pages++;
          state.lastRows = (res.data || []).length;
          updateStats();
          renderTablePreview();
          
          setStatus(`Scraped page ${state.pages} — ${state.data.length} rows total (${newAdded} new).`, "active");
          
          if (state.consecutiveZeroPages >= 3) {
            showMsg("No new unique rows found after 3 attempts. Stopping.", "finished");
            stopCrawl();
            return;
          }
          
          if (state.scraping && !shouldStopNow()) crawlLoop();
        }).catch((e) => {
          showMsg(e.message || "Failed to scrape.", "error");
          stopCrawl();
        });
      }).catch((e) => {
        showMsg(e.message || "Failed to scroll.", "error");
        stopCrawl();
      });
      return;
    }

    setStatus(`Clicking Next button on page ${state.pages + 1}...`, "active");

    const urlBefore = await new Promise((resolve) => {
      chrome.tabs.get(TAB_ID, (t) => resolve((t && t.url) || ""));
    });

    const clickResp = await sendToTab({ action: "clickNext", selector: state.nextSelector }).catch(() => null);

    if (clickResp && clickResp.error) {
      if (clickResp.errorId === "finished") {
        showMsg(clickResp.error, "finished");
        stopCrawl();
        return;
      }
      showMsg(clickResp.error, "error");
      stopCrawl();
      return;
    }

    const waitUrlChange = async () => {
      const start = Date.now();
      while (Date.now() - start < maxWait) {
        const u = await new Promise((resolve) => chrome.tabs.get(TAB_ID, (t) => resolve((t && t.url) || "")));
        if (u && u !== urlBefore) return true;
        await sleep(250);
      }
      return false;
    };

    setStatus(`Waiting for page ${state.pages + 1} to load...`, "active");
    await sleep(minDelay);
    await Promise.race([
      waitUrlChange(),
      waitForNetworkIdle(TAB_ID, Math.max(1500, maxWait - minDelay), 800),
    ]);

    setStatus(`Extracting data from page ${state.pages + 1}...`, "active");

    let newData = null;
    let attempts = 0;
    const maxAttempts = Math.max(Math.round((maxWait - minDelay) / 1000), 5);
    let triedHeuristicClick = false;

    while (attempts < maxAttempts && !newData && state.scraping) {
      attempts++;
      newData = await new Promise((resolve) => {
        sendToTab({ action: "getTableData", selector: state.tableSelector })
          .then((res) => {
            if (!res) return resolve(null);
          if (res.error) {
            sendToTab({ action: "findTables" })
              .then((ft) => {
                if (ft && ft.tableSelector) state.tableSelector = ft.tableSelector;
                resolve(null);
              })
              .catch(() => resolve(null));
            return;
          }
          if (!res.data || res.data.length === 0) return resolve(null);
          if (res.tableSelector) state.tableSelector = res.tableSelector;
          resolve(res);
          })
          .catch(() => resolve(null));
      });

      if (newData) {
        const sig = newData.signature || JSON.stringify(newData.data);
        if (sig === state.lastSignature) {
          newData = null;
          if (!triedHeuristicClick) {
            triedHeuristicClick = true;
            // Force heuristic Next click once if we didn't actually move pages
            await sendToTab({ action: "clickNext", selector: null }).catch(() => null);
            await sleep(800);
          }
        } else {
          state.lastSignature = sig;
        }
      }

      if (!newData && state.scraping) await sleep(1000);
    }

    if (!newData || !newData.data || newData.data.length === 0) {
      if (state.scraping) {
        showMsg("No more data on next page or timed out.", "finished");
        stopCrawl();
      }
      return;
    }

    const prevCount = state.data.length;
    const added = appendData(newData.data);
    const newAdded = state.data.length - prevCount;
    if (newAdded === 0) {
      showMsg("No new unique rows found. Stopping to prevent loop.", "finished");
      stopCrawl();
      return;
    }

    sendToGoogleSheet(added, false);

    state.pages++;
    state.lastRows = newData.data.length;
    updateStats();
    renderTablePreview();
    setProgress((state.pages / (state.pages + 1)) * 100);
    setStatus(`Page ${state.pages} — ${state.data.length} rows total (${newAdded} new).`, "active");

    if (state.scraping && !shouldStopNow()) crawlLoop();
  }

  function startCrawl() {
    state.gettingNext = false;
    state.scraping = true;
    state.startTime = state.startTime || Date.now();
    state.consecutiveZeroPages = 0;
    $("startScraping").style.display = "none";
    $("stopScraping").style.display = "";
    showMsg("", "error");
    showMsg("", "finished");
    setStatus("Starting crawl...", "active");
    crawlLoop();
  }

  // ---------- export ----------
  function toCsv(rows) {
    const esc = (v) => {
      const s = v == null ? "" : String(v);
      if (/[",\r\n\t]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
      return s;
    };
    return rows.map((r) => r.map(esc).join(",")).join("\r\n");
  }

  function toSpreadsheetXml(rows, sheetName) {
    const xmlEsc = (s) =>
      String(s == null ? "" : s)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");

    const sn = xmlEsc(sheetName || "ScrapeeData");
    const body = rows
      .map(
        (row) =>
          "<Row>" +
          row
            .map((cell) => `<Cell><Data ss:Type="String">${xmlEsc(cell)}</Data></Cell>`)
            .join("") +
          "</Row>",
      )
      .join("");

    return (
      `<?xml version="1.0"?>` +
      `<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" ` +
      `xmlns:o="urn:schemas-microsoft-com:office:office" ` +
      `xmlns:x="urn:schemas-microsoft-com:office:excel" ` +
      `xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">` +
      `<Worksheet ss:Name="${sn}"><Table>${body}</Table></Worksheet>` +
      `</Workbook>`
    );
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    chrome.downloads.download({ url, filename, saveAs: true }, () => {
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
    });
  }

  function prepareExportAoA() {
    const { fields, data } = processColumns(state.data);
    return [fields, ...data];
  }

  // ---------- DOM wiring ----------
  document.addEventListener("DOMContentLoaded", () => {
    // Defaults
    $("wait").style.display = "";
    $("app").style.display = "none";
    $("error").style.display = "none";
    $("finished").style.display = "none";
    $("instructions").style.display = "none";
    $("inputError").style.display = "none";
    $("progressWrap").style.display = "none";
    $("nextButton").style.display = "none";
    $("startScraping").style.display = "none";
    $("stopScraping").style.display = "none";

    sendToTab({ action: "findTables" })
      .then((resp) => {
        if (!resp || !resp.tableSelector) {
          showError("No data found on this page. Refresh the tab and try again.");
          return;
        }
        initSession(resp);
      })
      .catch((e) => showError(e.message || "Failed to connect to tab."));

    $("wrongTable").addEventListener("click", () => {
      $("hot").innerHTML = "";
      sendToTab({ action: "nextTable" })
        .then((resp) => {
          state.data = [];
          state.pages = 0;
          initSession(resp);
        })
        .catch((e) => showError(e.message || "Failed to connect to tab."));
    });

    $("nextButton").addEventListener("click", () => {
      setStatus('Click the "Next" button on the page...', "active");
      state.gettingNext = true;
      const ask = () => {
        sendToTab({ action: "getNextButton" })
          .then((resp) => {
          if (!state.gettingNext) return;
          if (resp && resp.selector) {
            state.nextSelector = resp.selector;
            state.gettingNext = false;
            localStorage.setItem("scrapeeNext:" + state.hostName, resp.selector);
            $("startScraping").style.display = "";
            setStatus('"Next" button saved. Ready to crawl.', "done");
          } else {
            setTimeout(ask, 250);
          }
        })
        .catch(() => setTimeout(ask, 500));
      };
      ask();
    });

    $("infiniteScroll").addEventListener("change", () => {
      state.config.infiniteScroll = $("infiniteScroll").checked;
      if (state.config.infiniteScroll) {
        $("nextButton").style.display = "none";
        $("showMoreContainer").style.display = "block";
        $("locateShowMore").style.display = state.config.useShowMore ? "block" : "none";
        if (state.config.useShowMore && !state.showMoreSelector) {
          $("startScraping").style.display = "none";
        } else {
          $("startScraping").style.display = "";
        }
      } else {
        $("nextButton").style.display = "";
        $("showMoreContainer").style.display = "none";
        if (!state.nextSelector) $("startScraping").style.display = "none";
      }
      saveConfig();
    });

    $("useShowMore").addEventListener("change", () => {
      state.config.useShowMore = $("useShowMore").checked;
      if (state.config.useShowMore) {
        $("locateShowMore").style.display = "block";
        if (!state.showMoreSelector) {
          $("startScraping").style.display = "none";
        } else {
          $("startScraping").style.display = "";
          sendToTab({ action: "markNextButton", selector: state.showMoreSelector }).catch(() => {});
        }
      } else {
        $("locateShowMore").style.display = "none";
        $("startScraping").style.display = "";
      }
      saveConfig();
    });

    $("locateShowMore").addEventListener("click", () => {
      setStatus('Click the "Show More" button on the page...', "active");
      state.gettingNext = true;
      const ask = () => {
        sendToTab({ action: "getNextButton" })
          .then((resp) => {
            if (!state.gettingNext) return;
            if (resp && resp.selector) {
              state.showMoreSelector = resp.selector;
              state.gettingNext = false;
              localStorage.setItem("scrapeeShowMore:" + state.hostName, resp.selector);
              $("startScraping").style.display = "";
              setStatus('"Show More" button saved. Ready to crawl.', "done");
            } else {
              setTimeout(ask, 250);
            }
          })
          .catch(() => setTimeout(ask, 500));
      };
      ask();
    });

    $("startScraping").addEventListener("click", startCrawl);
    $("stopScraping").addEventListener("click", stopCrawl);

    $("crawlDelay").addEventListener("input", () => {
      const v = Number.parseFloat($("crawlDelay").value);
      if (Number.isNaN(v) || v < 0 || v * 1000 >= state.config.maxWait) {
        showMsg("Min delay must be less than max.", "inputError");
        return;
      }
      showMsg("", "inputError");
      state.config.crawlDelay = Math.round(v * 1000);
      saveConfig();
    });

    $("maxWait").addEventListener("input", () => {
      const v = Number.parseFloat($("maxWait").value);
      if (Number.isNaN(v) || v * 1000 <= state.config.crawlDelay) {
        showMsg("Max delay must be greater than min.", "inputError");
        return;
      }
      showMsg("", "inputError");
      state.config.maxWait = Math.round(v * 1000);
      saveConfig();
    });

    $("maxPages").addEventListener("input", () => {
      const v = Number.parseInt($("maxPages").value || "0", 10);
      state.config.maxPages = Number.isFinite(v) && v > 0 ? v : 0;
      saveConfig();
    });

    $("maxRows").addEventListener("input", () => {
      const v = Number.parseInt($("maxRows").value || "0", 10);
      state.config.maxRows = Number.isFinite(v) && v > 0 ? v : 0;
      saveConfig();
    });

    $("webhookUrl").addEventListener("input", () => {
      state.config.webhookUrl = $("webhookUrl").value.trim();
      saveConfig();
    });

    $("liveAppend").addEventListener("change", () => {
      state.config.liveAppend = $("liveAppend").checked;
      saveConfig();
    });

    $("csvBtn").addEventListener("click", () => {
      if (!state.data.length) return;
      const aoa = prepareExportAoA();
      const csv = toCsv(aoa);
      downloadBlob(new Blob([csv], { type: "text/csv;charset=utf-8" }), fileNameBase() + ".csv");
    });

    $("xlsxBtn").addEventListener("click", () => {
      if (!state.data.length) return;
      const aoa = prepareExportAoA();
      const xml = toSpreadsheetXml(aoa, "ScrapeeData");
      downloadBlob(new Blob([xml], { type: "application/vnd.ms-excel" }), fileNameBase() + ".xls");
    });

    $("copyBtn").addEventListener("click", async () => {
      if (!state.data.length) return;
      const aoa = prepareExportAoA();
      const tsv = aoa.map((r) => r.map((v) => (v == null ? "" : String(v))).join("\t")).join("\n");
      try {
        await navigator.clipboard.writeText(tsv);
        setStatus("Copied! Paste into Excel or Sheets.", "done");
      } catch {
        setStatus("Copy failed (clipboard blocked).", "error");
      }
    });
  });
})();
