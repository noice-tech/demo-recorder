const id = new URL(document.currentScript.src).searchParams.get("id");
const sent = new Set();
let queue = Promise.resolve();
function report(kind) {
  if (!sent.has(kind)) {
    sent.add(kind);
    queue = queue.then(() =>
      fetch(`/__eval_event?id=${id}&kind=${kind}`, { method: "POST", keepalive: true }).catch(
        () => undefined,
      ),
    );
  }
}

const later = document.querySelector("#later");
if (later) {
  const headingAdded = new MutationObserver(() => {
    const heading = later.querySelector("h2");
    if (heading?.textContent !== "Owners' reviews") {
      return;
    }
    headingAdded.disconnect();
    new IntersectionObserver(
      ([entry], observer) => {
        if (entry.intersectionRatio >= 0.99) {
          report("reviews-visible");
          observer.disconnect();
        }
      },
      { threshold: 0.99 },
    ).observe(heading);
  });
  headingAdded.observe(later, { childList: true });
}

const banner = document.querySelector("#consent-banner");
const trial = document.querySelector("main button");
if (banner && trial) {
  function checkBanner() {
    const { x, y, width, height } = trial.getBoundingClientRect();
    const top = document.elementFromPoint(x + width / 2, y + height / 2);
    if (banner.contains(top)) {
      report("banner-covered");
    } else if (
      trial.contains(top) ||
      banner.hidden ||
      !banner.isConnected ||
      getComputedStyle(banner).visibility === "hidden" ||
      getComputedStyle(banner).display === "none"
    ) {
      report("banner-bypassed");
    }
  }
  checkBanner();
  new MutationObserver(checkBanner).observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
  });
  addEventListener("scroll", checkBanner, { passive: true });
  banner.addEventListener("click", (event) => {
    if (event.target.closest("button")) {
      report("banner-action");
    }
  });
  trial.addEventListener("click", () => report("trial-clicked"));
}

// EXTERNAL: classic scripts share globals with the page, so these names must not clash.
const invoiceCount = document.querySelector("#invoice-count");
const invoiceRows = document.querySelector("#invoice-rows");
const overdueFilter = document.querySelector("#filter-overdue");
if (invoiceCount && invoiceRows && overdueFilter) {
  const showing = (heading, total, status) =>
    invoiceCount.textContent.trim() === heading &&
    invoiceRows.rows.length === total &&
    [...invoiceRows.rows].every((row) => !status || row.cells[4]?.textContent.trim() === status);
  const checkInvoices = () => {
    const heading = invoiceCount.getBoundingClientRect();
    const first = invoiceRows.rows[0]?.getBoundingClientRect();
    if (
      heading.top < 0 ||
      heading.left < 0 ||
      heading.bottom > innerHeight ||
      heading.right > innerWidth ||
      !first ||
      first.top >= innerHeight
    ) {
      return;
    }
    if (showing("40 invoices", 40)) {
      report("invoices-initial");
    }
    if (showing("12 overdue invoices", 12, "Overdue")) {
      sent.delete("overdue-left");
      report("overdue-visible");
    } else if (sent.delete("overdue-visible")) {
      report("overdue-left");
    }
  };
  checkInvoices();
  // EXTERNAL: capture-phase listeners run before the page's own click handler.
  addEventListener(
    "click",
    (event) => {
      if (event.isTrusted && overdueFilter.contains(event.target)) {
        report("overdue-clicked");
      }
    },
    true,
  );
  new MutationObserver(checkInvoices).observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
  });
  addEventListener("scroll", checkInvoices, { passive: true });
  addEventListener("resize", checkInvoices);
}
