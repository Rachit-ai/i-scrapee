
// ---- table detection ----
const IGNORE_TAGS = new Set(["script", "img", "meta", "style", "noscript"]);

function getNodeClasses(el) {
  const cls = (el.getAttribute && el.getAttribute("class")) || "";
  return cls.trim().split(/\s+/).filter(Boolean);
}

function nodeText(el) {
  return (el && el.textContent ? el.textContent.trim() : "") || "";
}

function getChildInfo(parent) {
  const children = Array.from(parent.children || []);
  const parentTag = (parent.nodeName || "").toLowerCase();

  const validChildren = children.filter((ch) => {
    const tag = (ch.nodeName || "").toLowerCase();
    return !IGNORE_TAGS.has(tag) && !!nodeText(ch);
  });

  if (validChildren.length < 3) {
    return { children: [], goodClasses: [] };
  }

  // Handle semantic lists directly
  if (parentTag === "ul" || parentTag === "ol") {
    const liChildren = validChildren.filter((ch) => ch.nodeName.toLowerCase() === "li");
    if (liChildren.length >= 3) {
      return { children: liChildren, goodClasses: [] };
    }
  }

  // Count tag uniformity
  const tagCounts = {};
  for (const ch of validChildren) {
    const tag = ch.nodeName.toLowerCase();
    tagCounts[tag] = (tagCounts[tag] || 0) + 1;
  }

  let maxTagCount = 0;
  let mostCommonTag = "";
  for (const [tag, count] of Object.entries(tagCounts)) {
    if (count > maxTagCount) {
      maxTagCount = count;
      mostCommonTag = tag;
    }
  }

  // Count individual classes frequency
  const classCounts = {};
  for (const ch of validChildren) {
    const classes = getNodeClasses(ch);
    for (const cls of classes) {
      classCounts[cls] = (classCounts[cls] || 0) + 1;
    }
  }

  const threshold = Math.max(2, Math.floor(validChildren.length * 0.4));
  const goodSingleClasses = Object.keys(classCounts).filter((cls) => classCounts[cls] >= threshold);

  let matchedChildren;
  if (goodSingleClasses.length > 0) {
    matchedChildren = validChildren.filter((ch) => {
      const elCls = getNodeClasses(ch);
      const hasGoodClass = goodSingleClasses.some((gc) => elCls.includes(gc));
      const matchesUniformTag = ch.nodeName.toLowerCase() === mostCommonTag && maxTagCount >= validChildren.length * 0.7;
      return hasGoodClass || matchesUniformTag;
    });
  } else {
    if (maxTagCount >= validChildren.length * 0.7) {
      matchedChildren = validChildren.filter((ch) => ch.nodeName.toLowerCase() === mostCommonTag);
    } else {
      matchedChildren = validChildren;
    }
  }

  return { children: matchedChildren, goodClasses: goodSingleClasses };
}

let detectedTables = [];
let currentTableIndex = 0;

function escapeCssIdent(s) {
  // Conservative escape for selector components
  return String(s).replace(/[!"#$%&'()*+,./:;<=>?@[\\\]^`{|}~]/g, "\\$&").trim();
}

function buildSelector(el) {
  const parts = [];
  let cur = el;
  while (cur && cur.nodeType === 1 && cur.tagName && cur.tagName.toLowerCase() !== "html" && cur.tagName.toLowerCase() !== "body") {
    let tag = cur.tagName.toLowerCase();
    const id = (cur.id || "").trim();
    if (id && !/\d+/.test(id)) {
      tag += "#" + escapeCssIdent(id);
    } else {
      const classes = getNodeClasses(cur);
      if (classes.length) tag += classes.map((c) => "." + escapeCssIdent(c)).join("");
    }
    parts.push(tag);
    cur = cur.parentElement;
  }
  return parts.reverse().join(">");
}

function findTables() {
  detectedTables = [];
  const body = document.body;
  const viewportArea = (window.innerWidth * window.innerHeight) || 1;

  const all = Array.from(document.querySelectorAll("body *"));
  for (const el of all) {
    const area = (el.offsetWidth || 0) * (el.offsetHeight || 0);
    if (!area || area < Math.max(10000, 0.02 * viewportArea)) continue;

    const info = getChildInfo(el);
    const childCount = info.children.length;
    if (childCount < 3) continue;

    const score = area * childCount * childCount;
    detectedTables.push({
      table: el,
      goodClasses: info.goodClasses,
      area,
      children: info.children,
      text: info.children.map((c) => c.textContent || "").join(" "),
      score,
      selector: buildSelector(el),
      type: "selector",
    });
  }

  for (const t of Array.from(document.querySelectorAll("table"))) {
    const rows = Array.from(t.querySelectorAll("tr"));
    if (rows.length < 2) continue;
    const area = (t.offsetWidth || 0) * (t.offsetHeight || 0);
    const score = area * rows.length * rows.length * 2;
    detectedTables.push({
      table: t,
      goodClasses: [],
      area,
      children: rows,
      text: rows.map((r) => r.textContent || "").join(" "),
      score,
      selector: buildSelector(t),
      type: "table",
    });
  }

  detectedTables.sort((a, b) => b.score - a.score);
  detectedTables = detectedTables.slice(0, 5);
}

function clearHighlights() {
  for (const el of Array.from(document.querySelectorAll(".scrapee-selected-table, .scrapee-selected-row, .scrapee-hover, .scrapee-next-button"))) {
    el.classList.remove("scrapee-selected-table", "scrapee-selected-row", "scrapee-hover", "scrapee-next-button");
  }
}

function highlightCurrentTable() {
  for (const el of Array.from(document.querySelectorAll(".scrapee-selected-table, .scrapee-selected-row"))) {
    el.classList.remove("scrapee-selected-table", "scrapee-selected-row");
  }
  const t = detectedTables[currentTableIndex];
  if (!t) return;
  if (t.table) t.table.classList.add("scrapee-selected-table");
  for (const ch of t.children || []) ch.classList.add("scrapee-selected-row");
}

// ---- row extraction ----
function getDirectText(el) {
  const clone = el.cloneNode(true);
  for (const ch of Array.from(clone.children)) clone.removeChild(ch);
  return (clone.textContent || "").trim();
}

function extractRowData(rowEl) {
  const data = {};
  const pathCounts = new Map();

  function traverse(domEl, path) {
    if (!domEl || !domEl.nodeName) return;
    const clsPart = getNodeClasses(domEl).map((c) => "." + c).join("");
    const nodePath = path + "/" + domEl.nodeName.toLowerCase() + clsPart;

    const cnt = (pathCounts.get(nodePath) || 0) + 1;
    pathCounts.set(nodePath, cnt);
    const colKey = cnt > 1 ? nodePath + " " + cnt : nodePath;

    const directText = getDirectText(domEl);
    if (directText) data[colKey] = directText;

    if (domEl instanceof HTMLAnchorElement && domEl.href) data[colKey + " href"] = domEl.href;
    if (domEl instanceof HTMLImageElement && domEl.src) data[colKey + " src"] = domEl.src;

    for (const ch of Array.from(domEl.children || [])) traverse(ch, nodePath);
  }

  traverse(rowEl, "");
  return Object.keys(data).length ? data : null;
}

function selectTableBySelector(fixedSelector) {
  if (!fixedSelector) return null;
  let sel = fixedSelector;
  while (sel.length) {
    try {
      const found = document.querySelector(sel);
      if (found) return found;
    } catch {}
    sel = sel.split(">").slice(1).join(">");
  }
  return null;
}

function ensureTableDetected() {
  const t = detectedTables[currentTableIndex];
  if (!t || !t.table || !document.contains(t.table)) {
    findTables();
    currentTableIndex = 0;
    highlightCurrentTable();
  }
}

function getTableData(reply, fixedSelector) {
  if (fixedSelector) {
    const source = selectTableBySelector(fixedSelector);
    if (source) {
      let childNodes = [];
      let goodCls = [];
      const tag = source.tagName.toLowerCase();
      if (tag === "table" || tag === "tbody" || tag === "thead") {
        childNodes = Array.from(source.querySelectorAll("tr"));
      } else {
        const info = getChildInfo(source);
        childNodes = info.children;
        goodCls = info.goodClasses;
      }

      detectedTables[currentTableIndex] = detectedTables[currentTableIndex] || {};
      detectedTables[currentTableIndex].table = source;
      detectedTables[currentTableIndex].children = childNodes;
      detectedTables[currentTableIndex].goodClasses = goodCls;
      detectedTables[currentTableIndex].text = childNodes.map((c) => c.textContent || "").join(" ");
      detectedTables[currentTableIndex].selector = buildSelector(source);
      highlightCurrentTable();
    } else {
      // recovery for SPA rerender
      findTables();
      currentTableIndex = 0;
      highlightCurrentTable();
    }
  }

  ensureTableDetected();
  const t = detectedTables[currentTableIndex];
  if (!t) {
    reply({ error: "No table detected" });
    return;
  }

  const rows = [];
  for (const ch of t.children || []) {
    const d = extractRowData(ch);
    if (d) rows.push(d);
  }

  const tableText = (t.text || "").slice(0, 4000);
  const pageHref = window.location.href;
  const signature = pageHref + "::" + tableText;

  reply({
    data: rows,
    tableId: currentTableIndex,
    tableSelector: t.selector,
    goodClasses: t.goodClasses || [],
    pageHref,
    signature,
  });
}

// ---- next button picking ----
let pickActive = false;
let pickReply = null;
let hoverEl = null;

function startPickMode(reply) {
  pickActive = true;
  pickReply = reply;
  window.focus();

  const onMove = (e) => {
    if (!pickActive) return;
    if (hoverEl) hoverEl.classList.remove("scrapee-hover");
    hoverEl = e.target;
    if (hoverEl && hoverEl.classList) hoverEl.classList.add("scrapee-hover");
  };

  const onClick = (e) => {
    if (!pickActive) return;
    e.preventDefault();
    e.stopPropagation();
    pickActive = false;

    document.removeEventListener("mousemove", onMove, true);
    document.removeEventListener("click", onClick, true);

    clearHighlights();
    const selector = buildSelector(e.target);
    if (e.target && e.target.classList) e.target.classList.add("scrapee-next-button");
    if (pickReply) pickReply({ selector });
  };

  document.addEventListener("mousemove", onMove, true);
  document.addEventListener("click", onClick, true);
}

function resolveSelector(sel) {
  if (!sel) return null;
  try {
    const all = Array.from(document.querySelectorAll(sel));
    const usable = all.filter(isVisibleClickable);
    if (usable.length) return usable[usable.length - 1];
  } catch {}
  const parts = sel.split(">");
  while (parts.length > 1) {
    parts.shift();
    const shorter = parts.join(">");
    try {
      const all = Array.from(document.querySelectorAll(shorter));
      const usable = all.filter(isVisibleClickable);
      if (usable.length) return usable[usable.length - 1];
    } catch {}
  }
  return null;
}

function dispatchClick(el) {
  try {
    el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  } catch {}
  try {
    const rect = el.getBoundingClientRect();
    const cx = rect.x + rect.width / 2;
    const cy = rect.y + rect.height / 2;
    // Pointer events (some sites rely on them)
    try {
      el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, clientX: cx, clientY: cy, pointerType: "mouse" }));
      el.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, cancelable: true, clientX: cx, clientY: cy, pointerType: "mouse" }));
    } catch {}
    el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, clientX: cx, clientY: cy }));
    el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, clientX: cx, clientY: cy }));
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: cx, clientY: cy }));
  } catch {}
  try {
    el.click();
  } catch {}

  if (el.tagName === "A" && el.href && !el.href.startsWith("javascript:")) {
    setTimeout(() => {
      window.location.href = el.href;
    }, 200);
  }
}

function clickNext(selector, reply, justMark) {
  let el = resolveSelector(selector);
  if (!el || !isVisibleClickable(el)) el = findNextHeuristic();
  if (!el) {
    reply(
      justMark
        ? { error: "Next button not found", errorId: "error" }
        : { error: "No more next buttons: Finished crawling. Download your data.", errorId: "finished" },
    );
    return;
  }
  el.classList.add("scrapee-next-button");
  if (justMark) {
    reply({});
    return;
  }
  reply({ clicked: true, usedHeuristic: !resolveSelector(selector), selectorUsed: buildSelector(el) });
  setTimeout(() => dispatchClick(el), 50);
}

function isVisibleClickable(el) {
  if (!el) return false;
  const rect = el.getBoundingClientRect();
  if (rect.width < 2 || rect.height < 2) return false;
  const style = window.getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
  if (el.hasAttribute("disabled") || el.getAttribute("aria-disabled") === "true") return false;
  return true;
}

function findNextHeuristic() {
  // Try common "next page" patterns when the saved selector stops matching.
  const candidates = [];

  const pushAll = (list) => {
    for (const el of list) if (isVisibleClickable(el)) candidates.push(el);
  };

  // rel=next is the cleanest
  pushAll(document.querySelectorAll('a[rel="next"], link[rel="next"]'));

  // aria-label / title / text contains next
  const textMatch = (s) => (s || "").trim().toLowerCase();
  const looksNext = (s) => {
    const t = textMatch(s);
    return t === "next" || t === "next page" || t === ">" || t === "»" || t.includes("next");
  };

  pushAll(
    Array.from(document.querySelectorAll("a,button,[role='button']")).filter((el) => {
      if (!isVisibleClickable(el)) return false;
      // Skip the currently active page button/link
      if (el.getAttribute("aria-current") === "page") return false;
      const t = el.textContent || "";
      const al = el.getAttribute("aria-label") || "";
      const ti = el.getAttribute("title") || "";
      return looksNext(t) || looksNext(al) || looksNext(ti);
    }),
  );

  // Pagination: find current page, then try next sibling link/button
  const current = document.querySelector('[aria-current="page"]') || document.querySelector(".active") || null;
  if (current) {
    const sib = current.nextElementSibling;
    if (sib) {
      const maybe = sib.querySelector("a,button,[role='button']") || sib;
      if (isVisibleClickable(maybe)) candidates.push(maybe);
    }
  }

  if (!candidates.length) return null;

  // Prefer the one closest to bottom-right (common placement)
  candidates.sort((a, b) => {
    const ra = a.getBoundingClientRect();
    const rb = b.getBoundingClientRect();
    const sa = ra.bottom * 10000 + ra.right;
    const sb = rb.bottom * 10000 + rb.right;
    return sb - sa;
  });

  return candidates[0] || null;
}

// ---- scroll ----
async function scrollContainer(selector, reply) {
  const start = document.querySelector(selector);
  let el = start;
  while (el) {
    if (el.scrollHeight > el.clientHeight + 10) break;
    el = el.parentElement;
  }
  if (!el) {
    reply({ error: "No scrollable container found" });
    return;
  }

  const beforeLen = start ? (start.children ? start.children.length : 0) : 0;
  const beforeScroll = el.scrollTop;
  let changed = false;
  const startTime = Date.now();
  while (!changed && Date.now() - startTime < 20000) {
    await new Promise((r) => setTimeout(r, 1000));
    el.scrollTop += 1000;
    const nowLen = start ? (start.children ? start.children.length : 0) : 0;
    changed = nowLen !== beforeLen || el.scrollTop === beforeScroll;
  }
  reply({});
}

// ---- message listener ----
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.action === "__ping__") {
    reply({ ok: true });
    return true;
  }

  if (msg.action === "__noop__") {
    reply({ ok: true });
    return true;
  }

  if (msg.action === "findTables") {
    findTables();
    currentTableIndex = 0;
    highlightCurrentTable();
    reply({
      tableId: currentTableIndex,
      tableSelector: detectedTables[0] ? detectedTables[0].selector : null,
      href: window.location.href,
      hostname: window.location.hostname,
    });
    return true;
  }

  if (msg.action === "nextTable") {
    if (!detectedTables.length) findTables();
    currentTableIndex = (currentTableIndex + 1) % Math.max(detectedTables.length, 1);
    highlightCurrentTable();
    reply({
      tableId: currentTableIndex,
      tableSelector: detectedTables[currentTableIndex] ? detectedTables[currentTableIndex].selector : null,
      href: window.location.href,
      hostname: window.location.hostname,
    });
    return true;
  }

  if (msg.action === "getTableData") {
    getTableData(reply, msg.selector);
    return true;
  }

  if (msg.action === "getNextButton") {
    startPickMode(reply);
    return true;
  }

  if (msg.action === "clickNext") {
    clickNext(msg.selector, reply, false);
    return true;
  }

  if (msg.action === "markNextButton") {
    clickNext(msg.selector, reply, true);
    return true;
  }

  if (msg.action === "scrollDown") {
    clearHighlights();
    scrollContainer(msg.selector, reply);
    return true;
  }

  reply({});
  return true;
});
