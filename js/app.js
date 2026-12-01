const session = requireAuth();

if (!session) {
  throw new Error("Login required.");
}

let state = loadState();
let posCart = [];
let activeScanner = null;
const $ = (id) => document.getElementById(id);
const isOwner = session.role === "Owner";

const pageTitles = {
  dashboard: "Dashboard",
  checkout: "Point of Sale",
  products: "Product Management",
  sales: "Sales Transactions",
  inventory: "Inventory & Expenses",
  reports: "Reports & Profit and Loss",
  customers: "Customer Management",
  users: "Users & Audit Trail",
  settings: "System Settings"
};

function escapeHTML(value) {
  return String(value ?? "").replace(
    /[&<>"']/g,
    (character) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    })[character]
  );
}

function value(id) {
  return $(id)?.value.trim() || "";
}
function number(id) {
  return Number(value(id));
}
function setText(id, text) {
  if ($(id)) {
    $(id).textContent = text;
  }
}
function setHTML(id, html) {
  if ($(id)) {
    $(id).innerHTML = html;
  }
}
function on(id, event, handler) {
  $(id)?.addEventListener(event, handler);
}
function money(amount) {
  return Math.round(Number(amount) * 100) / 100;
}
function generateId(prefix) {
  return `${prefix}-${crypto.randomUUID()}`;
}
function audit(action) {
  logAudit(
    state,
    session.userId || session.username,
    session.role,
    action
  );
}
function commit(action) {
  if (action) audit(action);
  saveState(state);
  renderAll();
}
function ownerRequired() {
  if (!isOwner) {
    alert("Owner access required.");
    return false;
  }
  return true;
}
function emptyRow(columns, message) {
  return `
    <tr>
      <td colspan="${columns}" class="kpi-sub">
        ${escapeHTML(message)}
      </td>
    </tr>
  `;
}
function findProduct(sku) {
  return state.products.find(
    (product) =>
      String(product.sku).toUpperCase() ===
      String(sku).trim().toUpperCase()
  );
}
function recordStock(product, type, qty, reason) {
  state.stockLogs.push({
    id: generateId("STK"),
    date: localDate(),
    sku: product.sku,
    productName: product.name,
    type,
    qty,
    unitCost: product.unitCost,
    reason,
    user: session.userId
  });
}

function initShell() {
  setText(
    "user-badge",
    `${session.name} (${isOwner ? "Admin" : "Cashier"})`
  );
  on("logout-btn", "click", logoutUser);
  if (!isOwner) {
    document.querySelectorAll(".owner-only")
      .forEach((element) => {
        element.classList.add("hidden");
      });
  }
  document.querySelectorAll(".nav-btn")
    .forEach((button) => {
      const tab = button.dataset.tab;
      if (
        !isOwner &&
        ["users", "settings"].includes(tab)
      ) {
        button.classList.add("hidden");
      }
      button.addEventListener("click", () => {
        switchTab(tab);
      });
    });
  switchTab(
    isOwner ? "dashboard" : "checkout"
  );
}

function switchTab(tab) {
  if (
    !isOwner &&
    ["users", "settings"].includes(tab)
  ) {
    return;
  }
  stopScanner();
  document.querySelectorAll(".nav-btn")
    .forEach((button) => {
      button.classList.toggle(
        "active",
        button.dataset.tab === tab
      );
    });
  document.querySelectorAll(".tab-panel")
    .forEach((panel) => {
      panel.classList.toggle(
        "hidden",
        panel.id !== `tab-${tab}`
      );
    });

  setText(
    "page-title",
    pageTitles[tab] || "CCMC RTW Shop"
  );
  renderAll();

  if (tab === "checkout") {
    $("pos-sku-input")?.focus();
  }
}
function setCheckoutBanner(message, type = "info") {
  const banner = $("checkout-banner");
  if (!banner) return;
  banner.classList.remove(
    "hidden",
    "alert-info",
    "alert-error"
  );
  banner.classList.add(
    type === "error"
      ? "alert-error"
      : "alert-info"
  );
  banner.textContent = message;
}

function addPosItemToCart(sku, quantity = 1) {
  state = loadState();
  const product = findProduct(sku);
  const qty = Number(quantity);
  if (!product) {
    setCheckoutBanner(
      "Product not found.",
      "error"
    );
    return false;
  }

  if (!Number.isInteger(qty) || qty <= 0) {
    setCheckoutBanner(
      "Enter a valid quantity.",
      "error"
    );
    return false;
  }

  const existing = posCart.find(
    (item) => item.sku === product.sku
  );
  const currentQty = existing?.qty || 0;
  if (currentQty + qty > product.stock) {
    setCheckoutBanner(
      `Only ${product.stock} item(s) available.`,
      "error"
    );
    return false;
  }
  if (existing) {
    existing.qty += qty;
  } else {
    posCart.push({
      sku: product.sku,
      name: product.name,
      sizeVariant: product.sizeVariant,
      unitPrice: Number(product.sellingPrice),
      unitCost: Number(product.unitCost),
      qty
    });
  }

  setText(
    "pos-scan-feedback",
    `Added ${qty} × ${product.name}`
  );

  setCheckoutBanner(
    `${product.name} added to checkout.`
  );

  renderCheckoutModule();

  return true;
}

function adjustPosQty(sku, delta) {
  const item = posCart.find(
    (record) => record.sku === sku
  );

  if (!item) return;

  const product = findProduct(sku);
  const nextQty = item.qty + delta;

  if (nextQty <= 0) {
    removePosItem(sku);
    return;
  }

  if (!product || nextQty > product.stock) {
    setCheckoutBanner(
      "Insufficient available stock.",
      "error"
    );
    return;
  }

  item.qty = nextQty;

  renderPosCartAndTotals();
}

function removePosItem(sku) {
  posCart = posCart.filter(
    (item) => item.sku !== sku
  );

  renderPosCartAndTotals();
}

function getPosTotals() {
  const subtotal = money(
    posCart.reduce(
      (total, item) =>
        total + item.unitPrice * item.qty,
      0
    )
  );

  const discount = number("pos-discount-input");

  const validDiscount =
    Number.isFinite(discount) &&
    discount >= 0 &&
    discount <= subtotal;

  const totalDue = money(
    subtotal - (validDiscount ? discount : 0)
  );

  return {
    subtotal,
    discount,
    totalDue,
    validDiscount
  };
}

function createPaymentFields() {
  if ($("pos-payment-method")) return;

  const completeButton = $("pos-complete-btn");

  if (!completeButton) return;

  const paymentPanel = document.createElement("div");

  paymentPanel.id = "pos-payment-panel";
  paymentPanel.className = "card";

  paymentPanel.innerHTML = `
    <h3>Payment Details</h3>

    <div class="form-group">
      <label for="pos-payment-method">
        Payment Method
      </label>

      <select id="pos-payment-method">
        <option value="Cash">Cash</option>
        <option value="GCash">GCash</option>
      </select>
    </div>

    <div id="pos-cash-wrap">
      <div class="form-group">
        <label for="pos-cash">
          Amount Received (₱)
        </label>

        <input
          type="number"
          id="pos-cash"
          min="0"
          step="0.01"
          placeholder="Enter cash received"
        />
      </div>
    </div>

    <div id="pos-reference-wrap" hidden>
      <div class="form-group">
        <label for="pos-reference">
          GCash Reference Number
        </label>

        <input
          type="text"
          id="pos-reference"
          placeholder="Enter verified reference"
        />
      </div>

      <small>
        Verify the payment before completing checkout.
      </small>
    </div>

    <div class="card">
      <div class="kpi-label">
        Payment Summary
      </div>

      <div id="pos-change" class="kpi-value">
        Change: ₱0.00
      </div>
    </div>
  `;

  completeButton.before(paymentPanel);

  on(
    "pos-payment-method",
    "change",
    renderPosCartAndTotals
  );

  on(
    "pos-cash",
    "input",
    renderPosCartAndTotals
  );

  on(
    "pos-reference",
    "input",
    renderPosCartAndTotals
  );
}

function renderPosDropdownsAndStock() {
  const customerSelect = $("pos-customer-select");
  const productSelect = $("pos-product-select");

  if (customerSelect) {
    const previous = customerSelect.value;

    customerSelect.innerHTML = state.customers
      .map((customer) => `
        <option value="${escapeHTML(customer.id)}">
          ${escapeHTML(customer.name)}
        </option>
      `).join("");

    if (
      state.customers.some(
        (customer) => customer.id === previous
      )
    ) {
      customerSelect.value = previous;
    }
  }

  if (productSelect) {
    const previous = productSelect.value;

    productSelect.innerHTML =
      state.products.length
        ? state.products.map((product) => `
          <option
            value="${escapeHTML(product.sku)}"
            ${product.stock <= 0 ? "disabled" : ""}
          >
            ${escapeHTML(product.name)}
            (${escapeHTML(product.sizeVariant)})
            — ${formatPeso(product.sellingPrice)}
            — ${product.stock} left
          </option>
        `).join("")
        : `<option value="">No products available</option>`;

    if (
      state.products.some(
        (product) => product.sku === previous
      )
    ) {
      productSelect.value = previous;
    }
  }

  setHTML(
    "pos-stock-tbody",
    state.products.map((product) => `
      <tr>
        <td>${escapeHTML(product.sku)}</td>

        <td>
          ${escapeHTML(product.name)}
          <small>
            (${escapeHTML(product.sizeVariant)})
          </small>
        </td>

        <td>${formatPeso(product.sellingPrice)}</td>
        <td>${product.stock}</td>
      </tr>
    `).join("") ||
    emptyRow(4, "No products registered.")
  );

  setHTML(
    "pos-quick-tags",
    state.products.map((product) => `
      <button
        type="button"
        class="tag-chip-btn"
        data-pos-tag="${escapeHTML(product.sku)}"
        ${product.stock <= 0 ? "disabled" : ""}
      >
        <strong>
          ${escapeHTML(product.name)}
        </strong>

        <div class="kpi-sub">
          ${escapeHTML(product.sizeVariant)}
        </div>

        <div>
          ${formatPeso(product.sellingPrice)}
        </div>

        <small>${product.stock} available</small>
      </button>
    `).join("") ||
    `<p class="kpi-sub">No merchandise available.</p>`
  );

  $("pos-quick-tags")
    ?.querySelectorAll("[data-pos-tag]")
    .forEach((button) => {
      button.addEventListener("click", () => {
        addPosItemToCart(button.dataset.posTag);
      });
    });
}

function renderPosCartAndTotals() {
  const totals = getPosTotals();

  setHTML(
    "pos-cart-tbody",
    posCart.map((item, index) => `
      <tr>
        <td>
          <strong>${escapeHTML(item.name)}</strong>
          <br />
          <small>
            ${escapeHTML(item.sku)}
            · ${escapeHTML(item.sizeVariant)}
          </small>
        </td>

        <td>
          <button
            type="button"
            class="btn btn-secondary btn-sm"
            data-cart-index="${index}"
            data-delta="-1"
          >−</button>

          <strong>${item.qty}</strong>

          <button
            type="button"
            class="btn btn-secondary btn-sm"
            data-cart-index="${index}"
            data-delta="1"
          >+</button>
        </td>

        <td>
          ${formatPeso(item.unitPrice * item.qty)}
        </td>

        <td>
          <button
            type="button"
            class="btn btn-secondary btn-sm"
            data-remove-index="${index}"
          >Remove</button>
        </td>
      </tr>
    `).join("") ||
    emptyRow(4, "Your checkout cart is empty.")
  );

  $("pos-cart-tbody")
    ?.querySelectorAll("[data-cart-index]")
    .forEach((button) => {
      button.addEventListener("click", () => {
        const item =
          posCart[Number(button.dataset.cartIndex)];

        if (item) {
          adjustPosQty(
            item.sku,
            Number(button.dataset.delta)
          );
        }
      });
    });

  $("pos-cart-tbody")
    ?.querySelectorAll("[data-remove-index]")
    .forEach((button) => {
      button.addEventListener("click", () => {
        const item =
          posCart[Number(button.dataset.removeIndex)];

        if (item) removePosItem(item.sku);
      });
    });

  setText(
    "pos-subtotal",
    formatPeso(totals.subtotal)
  );

  setText(
    "pos-discount-display",
    `-${formatPeso(totals.discount)}`
  );

  setText(
    "pos-grand-total",
    formatPeso(totals.totalDue)
  );

  const method =
    value("pos-payment-method") || "Cash";

  const cash = number("pos-cash");

  const change = money(
    cash - totals.totalDue
  );

  if ($("pos-cash-wrap")) {
    $("pos-cash-wrap").hidden =
      method !== "Cash";
  }

  if ($("pos-reference-wrap")) {
    $("pos-reference-wrap").hidden =
      method !== "GCash";
  }

  if (method === "Cash") {
    setText(
      "pos-change",
      change >= 0
        ? `Change: ${formatPeso(change)}`
        : `Remaining: ${formatPeso(Math.abs(change))}`
    );
  } else {
    setText(
      "pos-change",
      "Manual GCash verification required."
    );
  }

  const validPayment =
    method === "Cash"
      ? Number.isFinite(cash) &&
        cash >= totals.totalDue
      : value("pos-reference").length > 0;

  if ($("pos-complete-btn")) {
    $("pos-complete-btn").disabled =
      posCart.length === 0 ||
      !totals.validDiscount ||
      !validPayment;
  }
}

function completeCheckout() {
  if (!posCart.length) {
    setCheckoutBanner(
      "Add products before checkout.",
      "error"
    );
    return;
  }

  state = loadState();

  for (const item of posCart) {
    const product = findProduct(item.sku);

    if (!product || item.qty > product.stock) {
      setCheckoutBanner(
        `Insufficient stock for ${item.name}.`,
        "error"
      );
      return;
    }

    if (
      Number(product.sellingPrice) !== item.unitPrice
    ) {
      item.unitPrice = Number(product.sellingPrice);

      renderPosCartAndTotals();

      setCheckoutBanner(
        "A product price changed. Review the total.",
        "error"
      );

      return;
    }
  }

  const {
    subtotal,
    discount,
    totalDue,
    validDiscount
  } = getPosTotals();

  if (!validDiscount) {
    setCheckoutBanner(
      "Invalid discount amount.",
      "error"
    );
    return;
  }

  const method = value("pos-payment-method");

  const received =
    method === "Cash"
      ? number("pos-cash")
      : totalDue;

  const reference = value("pos-reference");

  if (
    !Number.isFinite(received) ||
    received < totalDue
  ) {
    setCheckoutBanner(
      "Insufficient payment.",
      "error"
    );
    return;
  }

  if (method === "GCash" && !reference) {
    setCheckoutBanner(
      "Enter the verified GCash reference.",
      "error"
    );
    return;
  }

  if (
    method === "GCash" &&
    state.receipts.some(
      (receipt) =>
        receipt.method === "GCash" &&
        receipt.reference === reference
    )
  ) {
    setCheckoutBanner(
      "This payment reference has already been used.",
      "error"
    );
    return;
  }

  if (
    method === "GCash" &&
    !confirm("Have you verified the GCash payment?")
  ) {
    return;
  }

  const customer = state.customers.find(
    (record) =>
      record.id === value("pos-customer-select")
  ) || state.customers[0];

  const receiptId = generateId("CHK");
  const date = localDate();

  const receiptItems = [];

  let remainingDiscount =
    Math.round(discount * 100);

  let remainingSubtotal =
    Math.round(subtotal * 100);

  posCart.forEach((item, index) => {
    const product = findProduct(item.sku);

    const lineTotal =
      Math.round(item.unitPrice * item.qty * 100);

    const lineDiscount =
      index === posCart.length - 1
        ? remainingDiscount
        : Math.min(
            lineTotal,
            remainingDiscount,
            remainingSubtotal > 0
              ? Math.round(
                  lineTotal /
                  remainingSubtotal *
                  remainingDiscount
                )
              : 0
          );

    remainingDiscount -= lineDiscount;
    remainingSubtotal -= lineTotal;

    const sale = {
      id: generateId("SL"),
      receiptId,
      date,

      customerId:
        customer?.id || "CUST-001",

      customerName:
        customer?.name || "Walk-in Customer",

      sku: product.sku,
      productName: product.name,
      qty: item.qty,

      unitPrice: item.unitPrice,
      unitCostAtSale: Number(product.unitCost),

      discount: lineDiscount / 100,

      cashierId: session.userId,
      cashierName: session.name,
      paymentMethod: method,
      status: "Completed"
    };

    state.sales.push(sale);

    product.stock -= item.qty;

    recordStock(
      product,
      "Sale",
      -item.qty,
      receiptId
    );

    receiptItems.push({
      ...item,
      saleId: sale.id,
      discount: sale.discount
    });
  });

  state.receipts.push({
    receiptId,
    date,

    time: new Date().toLocaleTimeString(),

    customerId:
      customer?.id || "CUST-001",

    customerName:
      customer?.name || "Walk-in Customer",

    cashierId: session.userId,
    cashierName: session.name,

    items: receiptItems,

    subtotal,
    discount,
    totalDue,

    method,
    received,

    change:
      method === "Cash"
        ? money(received - totalDue)
        : 0,

    reference:
      method === "GCash" ? reference : "",

    status: "Completed"
  });

  audit(
    `Completed checkout ${receiptId}: ` +
    formatPeso(totalDue)
  );

  saveState(state);

  posCart = [];

  [
    "pos-discount-input",
    "pos-cash",
    "pos-reference"
  ].forEach((id) => {
    if ($(id)) $(id).value = "";
  });

  renderAll();

  setCheckoutBanner(
    `Transaction completed. Total: ` +
    `${formatPeso(totalDue)}. ` +
    `Change: ${formatPeso(received - totalDue)}`
  );

  $("pos-sku-input")?.focus();
}

function renderSessionReceipts() {
  setText(
    "pos-receipt-count",
    `${state.receipts.length} transaction(s)`
  );

  setHTML(
    "pos-receipts-log",
    state.receipts.slice().reverse()
      .map((receipt, index) => `
        <div class="receipt-card">

          <strong>
            ${escapeHTML(receipt.receiptId)}
          </strong>

          <p class="kpi-sub">
            ${escapeHTML(receipt.date || "")}
            ${escapeHTML(receipt.time || "")}
          </p>

          <p>
            Customer:
            ${escapeHTML(receipt.customerName)}
          </p>

          <p>
            Cashier:
            ${escapeHTML(receipt.cashierId || "N/A")}
          </p>

          ${receipt.items.map((item) => `
            <div>
              ${item.qty} ×
              ${escapeHTML(item.name)}
              — ${formatPeso(item.qty * item.unitPrice)}
            </div>
          `).join("")}

          <hr />

          <p>
            Total:
            <strong>
              ${formatPeso(receipt.totalDue)}
            </strong>
          </p>

          <p>
            Payment:
            ${escapeHTML(receipt.method || "N/A")}
          </p>

          <p>
            Change:
            ${formatPeso(receipt.change)}
          </p>

          <button
            type="button"
            class="btn btn-secondary btn-sm"
            data-print-receipt="${index}"
          >
            Print Transaction Slip
          </button>
        </div>
      `).join("") ||
      `<p class="kpi-sub">No completed transactions.</p>`
  );

  $("pos-receipts-log")
    ?.querySelectorAll("[data-print-receipt]")
    .forEach((button) => {
      button.addEventListener("click", () => {
        const receipt = state.receipts
          .slice()
          .reverse()[
            Number(button.dataset.printReceipt)
          ];

        if (receipt) {
          printReceipt(receipt.receiptId);
        }
      });
    });
}

function printReceipt(receiptId) {
  const receipt = state.receipts.find(
    (record) => record.receiptId === receiptId
  );

  if (!receipt) return;

  const printWindow = window.open(
    "",
    "_blank",
    "width=420,height=700"
  );

  if (!printWindow) {
    alert("Allow pop-ups to print the transaction slip.");
    return;
  }

  printWindow.document.write(`
    <!DOCTYPE html>
    <html>
      <head>
        <title>CCMC Transaction Slip</title>

        <style>
          body {
            font-family: monospace;
            max-width: 320px;
            margin: 20px auto;
            font-size: 12px;
          }

          h2, .center {
            text-align: center;
          }

          hr {
            border: 0;
            border-top: 1px dashed #555;
          }

          table {
            width: 100%;
            border-collapse: collapse;
          }

          td {
            padding: 5px 0;
          }

          .right {
            text-align: right;
          }
        </style>
      </head>

      <body>

        <h2>CCMC RTW SHOP</h2>

        <p class="center">
          Imus, Cavite<br />
          Sportswear & RTW
        </p>

        <hr />

        <p>SALES TRANSACTION SLIP</p>

        <p>
          Ref: ${escapeHTML(receipt.receiptId)}
        </p>

        <p>
          Date: ${escapeHTML(receipt.date || "")}
        </p>

        <p>
          Cashier:
          ${escapeHTML(receipt.cashierName || receipt.cashierId)}
        </p>

        <p>
          Customer:
          ${escapeHTML(receipt.customerName)}
        </p>

        <hr />

        <table>
          ${receipt.items.map((item) => `
            <tr>
              <td>
                ${item.qty} ×
                ${escapeHTML(item.name)}
              </td>

              <td class="right">
                ${formatPeso(item.qty * item.unitPrice)}
              </td>
            </tr>
          `).join("")}
        </table>

        <hr />

        <p>
          Subtotal:
          ${formatPeso(
            receipt.subtotal ??
            receipt.items.reduce(
              (sum, item) =>
                sum + item.qty * item.unitPrice,
              0
            )
          )}
        </p>

        <p>
          Discount:
          ${formatPeso(receipt.discount)}
        </p>

        <h3>
          TOTAL: ${formatPeso(receipt.totalDue)}
        </h3>

        <p>
          Payment:
          ${escapeHTML(receipt.method)}
        </p>

        <p>
          Received:
          ${formatPeso(receipt.received)}
        </p>

        <p>
          Change:
          ${formatPeso(receipt.change)}
        </p>

        <hr />

        <p class="center">
          Thank you for shopping!
        </p>

        <p class="center">
          Internal transaction slip.<br />
          Not an official tax invoice.
        </p>

      </body>
    </html>
  `);

  printWindow.document.close();
  printWindow.focus();
  printWindow.print();
}

function renderCheckoutModule() {
  renderPosDropdownsAndStock();
  renderPosCartAndTotals();
  renderSessionReceipts();
}

on("pos-sku-input", "keydown", (event) => {
  if (event.key !== "Enter") return;

  event.preventDefault();

  if (addPosItemToCart(event.target.value)) {
    event.target.value = "";
  }
});

on("pos-sku-add-btn", "click", () => {
  if (addPosItemToCart(value("pos-sku-input"))) {
    $("pos-sku-input").value = "";
    $("pos-sku-input").focus();
  }
});

on("pos-manual-form", "submit", (event) => {
  event.preventDefault();

  if (
    addPosItemToCart(
      value("pos-product-select"),
      number("pos-qty-input")
    )
  ) {
    $("pos-qty-input").value = "1";
  }
});

on(
  "pos-discount-input",
  "input",
  renderPosCartAndTotals
);

on("pos-clear-cart-btn", "click", () => {
  if (
    posCart.length &&
    !confirm("Cancel the current transaction?")
  ) {
    return;
  }

  posCart = [];

  [
    "pos-discount-input",
    "pos-cash",
    "pos-reference"
  ].forEach((id) => {
    if ($(id)) $(id).value = "";
  });

  renderCheckoutModule();

  setCheckoutBanner("Transaction cleared.");
});

on(
  "pos-complete-btn",
  "click",
  completeCheckout
);

async function stopScanner() {
  if (!activeScanner) return;

  const scanner = activeScanner;
  activeScanner = null;

  try {
    await scanner.stop();
    scanner.clear();
  } catch (error) {
    console.warn(error);
  }

  $("pos-qr-reader")
    ?.classList.add("hidden");

  setText("pos-camera-btn", "Scan Camera");
}

on("pos-camera-btn", "click", async () => {
  if (activeScanner) {
    await stopScanner();
    return;
  }

  if (typeof Html5Qrcode === "undefined") {
    setCheckoutBanner(
      "Scanner library is unavailable.",
      "error"
    );
    return;
  }

  $("pos-qr-reader")
    ?.classList.remove("hidden");

  try {
    activeScanner =
      new Html5Qrcode("pos-qr-reader");

    let processed = false;

    await activeScanner.start(
      { facingMode: "environment" },

      {
        fps: 10,
        qrbox: {
          width: 220,
          height: 140
        }
      },

      async (decodedText) => {
        if (processed) return;

        processed = true;

        addPosItemToCart(decodedText);

        await stopScanner();
      },

      () => {}
    );

    setText(
      "pos-camera-btn",
      "Stop Camera"
    );

  } catch (error) {
    console.error(error);

    await stopScanner();

    setCheckoutBanner(
      "Unable to access camera. Enter the SKU manually.",
      "error"
    );
  }
});

function getDateFilterValues(
  periodId,
  startId,
  endId
) {
  return {
    period: value(periodId) || "all",

    options: {
      startDate: value(startId),
      endDate: value(endId)
    }
  };
}

function syncCustomDateVisibility(
  periodId,
  containerId
) {
  $(containerId)?.classList.toggle(
    "hidden",
    value(periodId) !== "custom"
  );
}

function renderDashboard() {
  syncCustomDateVisibility(
    "dash-period",
    "dash-custom-dates"
  );

  const { period, options } =
    getDateFilterValues(
      "dash-period",
      "dash-start-date",
      "dash-end-date"
    );

  const pnl = computeProfitAndLoss(
    state,
    period,
    options
  );

  const sales = state.sales.filter(
    (sale) =>
      sale.status !== "Voided" &&
      isDateInPeriod(
        sale.date,
        period,
        options
      )
  );

  const transactionCount = new Set(
    sales.map(
      (sale) => sale.receiptId || sale.id
    )
  ).size;

  const lowStock = state.products.filter(
    (product) =>
      product.stock <= state.lowStockThreshold
  );

  const totalUnits = state.products.reduce(
    (sum, product) =>
      sum + Number(product.stock),
    0
  );

  const kpis = [
    {
      label: "Net Sales",
      value: formatPeso(pnl.netSales),
      description: "After discounts and returns"
    },

    {
      label: "Transactions",
      value: transactionCount,
      description: "Completed transactions"
    },

    {
      label: "Inventory Units",
      value: totalUnits,
      description: `${state.products.length} active SKUs`
    },

    {
      label: "Low Stock",
      value: lowStock.length,
      description:
        `Threshold: ${state.lowStockThreshold}`
    }
  ];

  if (isOwner) {
    kpis.push({
      label: "Net Profit / Loss",
      value: formatPeso(pnl.netProfit),
      description: `Margin: ${pnl.netMargin}`
    });
  }

  setHTML(
    "dashboard-kpis",
    kpis.map((kpi) => `
      <div class="card">
        <div class="kpi-label">
          ${escapeHTML(kpi.label)}
        </div>

        <div class="kpi-value">
          ${escapeHTML(kpi.value)}
        </div>

        <div class="kpi-sub">
          ${escapeHTML(kpi.description)}
        </div>
      </div>
    `).join("")
  );

  const categories = new Map();

  sales.forEach((sale) => {
    const product = findProduct(sale.sku);

    const category =
      product?.category || "Uncategorized";

    const total =
      sale.unitPrice * sale.qty -
      Number(sale.discount || 0);

    categories.set(
      category,
      (categories.get(category) || 0) + total
    );
  });

  const max = Math.max(
    1,
    ...categories.values()
  );

  setHTML(
    "category-bars",
    Array.from(categories.entries())
      .map(([category, total]) => `
        <div class="bar-row">
          <div class="bar-meta">
            <span>${escapeHTML(category)}</span>
            <strong>${formatPeso(total)}</strong>
          </div>

          <div class="bar-track">
            <div
              class="bar-fill"
              style="width:${total / max * 100}%"
            ></div>
          </div>
        </div>
      `).join("") ||
      `<p class="kpi-sub">No sales recorded.</p>`
  );

  setHTML(
    "low-stock-list",
    lowStock.map((product) => `
      <div class="bar-row">
        <div class="bar-meta">

          <span>
            ${escapeHTML(product.name)}
            (${escapeHTML(product.sizeVariant)})
          </span>

          <span class="badge badge-danger">
            ${product.stock} left
          </span>

        </div>
      </div>
    `).join("") ||
    `<p class="kpi-sub">No low-stock items.</p>`
  );

  setHTML(
    "recent-sales-tbody",
    sales.slice().reverse().slice(0, 6)
      .map((sale) => `
        <tr>
          <td>${escapeHTML(sale.id)}</td>
          <td>${escapeHTML(sale.date)}</td>
          <td>${escapeHTML(sale.productName)}</td>
          <td>${sale.qty}</td>

          <td>
            ${formatPeso(
              sale.unitPrice * sale.qty -
              Number(sale.discount || 0)
            )}
          </td>

          <td>${escapeHTML(sale.status)}</td>
        </tr>
      `).join("") ||
      emptyRow(6, "No recent sales.")
  );
}

[
  "dash-period",
  "dash-start-date",
  "dash-end-date"
].forEach((id) => {
  on(id, "change", renderDashboard);
});

function renderProducts() {
  setHTML(
    "products-tbody",
    state.products.map((product) => `
      <tr>
        <td>${escapeHTML(product.sku)}</td>
        <td>${escapeHTML(product.name)}</td>
        <td>${escapeHTML(product.category)}</td>
        <td>${escapeHTML(product.sizeVariant)}</td>

        <td>
          ${isOwner
            ? formatPeso(product.unitCost)
            : "Restricted"}
        </td>

        <td>
          ${formatPeso(product.sellingPrice)}
        </td>

        <td>${product.stock}</td>

        <td>
          <span class="badge ${
            product.stock <= state.lowStockThreshold
              ? "badge-danger"
              : "badge-success"
          }">
            ${
              product.stock === 0
                ? "Out of Stock"
                : product.stock <= state.lowStockThreshold
                  ? "Low Stock"
                  : "Available"
            }
          </span>
        </td>
      </tr>
    `).join("") ||
    emptyRow(8, "No products registered.")
  );
}

function firstValue(...ids) {
  for (const id of ids) {
    if ($(id)) return value(id);
  }

  return "";
}

on("product-form", "submit", (event) => {
  event.preventDefault();

  if (!ownerRequired()) return;

  state = loadState();

  const sku = firstValue(
    "prod-sku",
    "product-sku"
  ).toUpperCase();

  const name = firstValue(
    "prod-name",
    "product-name"
  );

  const category = firstValue(
    "prod-category",
    "product-category"
  );

  const sizeVariant = firstValue(
    "prod-size",
    "prod-variant",
    "product-size"
  );

  const unitCost = Number(
    firstValue(
      "prod-cost",
      "product-cost",
      "prod-unit-cost"
    )
  );

  const sellingPrice = Number(
    firstValue(
      "prod-price",
      "product-price",
      "prod-selling-price"
    )
  );

  const stock = Number(
    firstValue(
      "prod-stock",
      "product-stock",
      "prod-qty"
    )
  );

  if (!sku || !name || !category) {
    alert("Complete the product information.");
    return;
  }

  if (
    !Number.isFinite(unitCost) ||
    !Number.isFinite(sellingPrice) ||
    unitCost < 0 ||
    sellingPrice <= 0 ||
    !Number.isInteger(stock) ||
    stock < 0
  ) {
    alert("Invalid product cost, price, or quantity.");
    return;
  }

  if (findProduct(sku)) {
    alert("This SKU already exists.");
    return;
  }

  const product = {
    sku,
    name,
    category,
    sizeVariant,
    unitCost,
    sellingPrice,
    stock,
    dateAdded: localDate()
  };

  state.products.push(product);

  if (stock > 0) {
    recordStock(
      product,
      "Initial Stock",
      stock,
      "New product registration"
    );
  }

  event.target.reset();

  commit(`Registered product ${sku} (${name})`);
});

function populateSalesAndInventoryDropdowns() {
  const productIds = [
    "sale-product",
    "sale-product-select",
    "stock-product",
    "stockin-product",
    "loss-product",
    "return-product"
  ];

  productIds.forEach((id) => {
    const element = $(id);

    if (!element) return;

    const previous = element.value;

    element.innerHTML = state.products
      .map((product) => `
        <option value="${escapeHTML(product.sku)}">
          ${escapeHTML(product.sku)}
          — ${escapeHTML(product.name)}
          (${product.stock} available)
        </option>
      `).join("") ||
      `<option value="">No products</option>`;

    if (findProduct(previous)) {
      element.value = previous;
    }
  });

  [
    "sale-customer",
    "sale-customer-select"
  ].forEach((id) => {
    if (!$(id)) return;

    $(id).innerHTML = state.customers
      .map((customer) => `
        <option value="${escapeHTML(customer.id)}">
          ${escapeHTML(customer.name)}
        </option>
      `).join("");
  });
}

function renderSalesLedger() {
  const rows = state.sales
    .slice()
    .reverse()
    .map((sale) => `
      <tr>
        <td>${escapeHTML(sale.id)}</td>
        <td>${escapeHTML(sale.date)}</td>
        <td>${escapeHTML(sale.customerName)}</td>
        <td>${escapeHTML(sale.productName)}</td>
        <td>${sale.qty}</td>
        <td>${formatPeso(sale.unitPrice)}</td>
        <td>${formatPeso(sale.discount)}</td>

        <td>
          ${formatPeso(
            sale.unitPrice * sale.qty -
            Number(sale.discount || 0)
          )}
        </td>

        <td>
          ${escapeHTML(sale.paymentMethod || "N/A")}
        </td>

        <td>
          ${escapeHTML(sale.cashierId || "N/A")}
        </td>

        <td>
          <span class="badge ${
            sale.status === "Voided"
              ? "badge-danger"
              : "badge-success"
          }">
            ${escapeHTML(sale.status)}
          </span>
        </td>
      </tr>
    `).join("");

  setHTML(
    "sales-tbody",
    rows || emptyRow(11, "No transactions recorded.")
  );

  setHTML(
    "sales-ledger-tbody",
    rows || emptyRow(11, "No transactions recorded.")
  );
}

// Direct new sales to the cashier checkout.
on("sale-form", "submit", (event) => {
  event.preventDefault();

  const sku = firstValue(
    "sale-product",
    "sale-product-select",
    "sale-sku-scan"
  );

  const qty = Number(
    firstValue("sale-qty", "sale-quantity") || 1
  );

  if (addPosItemToCart(sku, qty)) {
    switchTab("checkout");
  }
});

function stockIn(sku, qty, cost, reason) {
  const product = findProduct(sku);

  if (
    !product ||
    !Number.isInteger(qty) ||
    qty <= 0 ||
    !Number.isFinite(cost) ||
    cost < 0
  ) {
    alert("Invalid stock-in details.");
    return false;
  }

  product.unitCost =
    computeWeightedAverageCost(
      product.stock,
      product.unitCost,
      qty,
      cost
    );

  product.stock += qty;

  recordStock(
    product,
    "Stock In",
    qty,
    reason || "New stock delivery"
  );

  return true;
}

function stockOut(sku, qty, reason) {
  const product = findProduct(sku);

  if (
    !product ||
    !Number.isInteger(qty) ||
    qty <= 0 ||
    qty > product.stock
  ) {
    alert("Invalid quantity or insufficient stock.");
    return false;
  }

  product.stock -= qty;

  recordStock(
    product,
    "Stock Out",
    -qty,
    reason || "Inventory adjustment"
  );

  return true;
}

function recordInventoryLoss(sku, qty, reason) {
  if (!ownerRequired()) return false;

  const product = findProduct(sku);

  if (
    !product ||
    !Number.isInteger(qty) ||
    qty <= 0 ||
    qty > product.stock
  ) {
    alert("Invalid inventory loss quantity.");
    return false;
  }

  product.stock -= qty;

  const lossAmount =
    money(product.unitCost * qty);

  state.inventoryLosses.push({
    id: generateId("LOSS"),
    date: localDate(),
    sku: product.sku,
    productName: product.name,
    qty,
    unitCost: product.unitCost,
    lossAmount,
    reason
  });

  recordStock(
    product,
    "Inventory Loss",
    -qty,
    reason
  );

  return true;
}

function recordExpense(category, amount, notes) {
  if (!ownerRequired()) return false;

  if (
    !category ||
    !Number.isFinite(amount) ||
    amount <= 0
  ) {
    alert("Enter a valid expense.");
    return false;
  }

  state.expenses.push({
    id: generateId("EXP"),
    date: localDate(),
    category,
    amount: money(amount),
    notes,
    userId: session.userId
  });

  return true;
}

on("inventory-form", "submit", (event) => {
  event.preventDefault();

  state = loadState();

  const type = firstValue(
    "inventory-type",
    "inv-type",
    "inventory-action"
  ).toLowerCase().replace(/[^a-z]/g, "");

  let success = false;

  if (type === "stockin") {
    success = stockIn(
      firstValue(
        "stockin-product",
        "stock-product",
        "stock-sku"
      ),

      Number(
        firstValue(
          "stockin-qty",
          "stock-qty"
        )
      ),

      Number(
        firstValue(
          "stockin-cost",
          "stock-cost"
        )
      ),

      firstValue(
        "stockin-reason",
        "stock-reason"
      )
    );

  } else if (type === "stockout") {
    success = stockOut(
      firstValue(
        "stock-product",
        "stock-sku"
      ),

      number("stock-qty"),
      value("stock-reason")
    );

  } else if (
    ["loss", "inventoryloss", "damage"].includes(type)
  ) {
    success = recordInventoryLoss(
      firstValue("loss-product", "loss-sku"),
      number("loss-qty"),
      value("loss-reason") || "Inventory write-off"
    );

  } else if (
    ["expense", "operatingexpense"].includes(type)
  ) {
    success = recordExpense(
      value("exp-category"),
      number("exp-amount"),
      value("exp-notes")
    );

  } else {
    alert("Select a valid inventory operation.");
  }

  if (success) {
    event.target.reset();

    commit(`Completed inventory operation: ${type}`);
  }
});

function renderStockHistory() {
  setHTML(
    "stock-history-tbody",
    state.stockLogs.slice().reverse()
      .map((record) => `
        <tr>
          <td>${escapeHTML(record.id)}</td>
          <td>${escapeHTML(record.date)}</td>
          <td>${escapeHTML(record.productName)}</td>
          <td>${escapeHTML(record.type)}</td>
          <td>${record.qty}</td>

          <td>
            ${isOwner
              ? formatPeso(record.unitCost)
              : "Restricted"}
          </td>

          <td>${escapeHTML(record.reason)}</td>
        </tr>
      `).join("") ||
      emptyRow(7, "No stock movements recorded.")
  );
}

function processReturn(saleId, quantity, resalable, reason) {
  if (!ownerRequired()) return false;

  state = loadState();

  const sale = state.sales.find(
    (record) => record.id === saleId
  );

  if (!sale || sale.status === "Voided") {
    alert("Invalid sales transaction.");
    return false;
  }

  const previousReturns = state.returns.filter(
    (record) => record.saleId === saleId
  );

  const returnedQty = previousReturns.reduce(
    (sum, record) => sum + record.qty,
    0
  );

  const qty = Number(quantity);

  if (
    !Number.isInteger(qty) ||
    qty <= 0 ||
    returnedQty + qty > sale.qty
  ) {
    alert("Invalid return quantity.");
    return false;
  }

  const product = findProduct(sale.sku);

  if (!product) {
    alert("Original product is unavailable.");
    return false;
  }

  const netSale =
    sale.unitPrice * sale.qty -
    Number(sale.discount || 0);

  const previousRefund = previousReturns.reduce(
    (sum, record) =>
      sum + Number(record.refundAmount),
    0
  );

  const refundAmount =
    returnedQty + qty === sale.qty
      ? money(netSale - previousRefund)
      : money(netSale / sale.qty * qty);

  state.returns.push({
    id: generateId("RET"),
    saleId,
    date: localDate(),
    sku: sale.sku,
    qty,
    refundAmount,
    unitCost: sale.unitCostAtSale,
    resalable,
    reason,
    userId: session.userId
  });

  if (resalable) {
    product.unitCost =
      computeWeightedAverageCost(
        product.stock,
        product.unitCost,
        qty,
        sale.unitCostAtSale
      );

    product.stock += qty;

    recordStock(
      product,
      "Customer Return",
      qty,
      reason
    );
  }

  commit(
    `Processed return for ${saleId}: ` +
    formatPeso(refundAmount)
  );

  return true;
}

on("return-form", "submit", (event) => {
  event.preventDefault();

  const condition = firstValue(
    "return-condition",
    "return-resalable"
  ).toLowerCase();

  const resalable =
    ["resalable", "yes", "true", "good"]
      .includes(condition);

  if (
    processReturn(
      firstValue("return-sale", "return-sale-id"),
      number("return-qty"),
      resalable,
      value("return-reason")
    )
  ) {
    event.target.reset();
  }
});

function renderCustomers() {
  setHTML(
    "customers-tbody",
    state.customers.map((customer) => {
      const sales = state.sales.filter(
        (sale) =>
          sale.customerId === customer.id &&
          sale.status !== "Voided"
      );

      const transactionCount = new Set(
        sales.map(
          (sale) => sale.receiptId || sale.id
        )
      ).size;

      const saleIds = new Set(
        sales.map((sale) => sale.id)
      );

      const grossSpent = sales.reduce(
        (sum, sale) =>
          sum +
          sale.unitPrice * sale.qty -
          Number(sale.discount || 0),
        0
      );

      const refunds = state.returns
        .filter(
          (record) => saleIds.has(record.saleId)
        )
        .reduce(
          (sum, record) =>
            sum + Number(record.refundAmount),
          0
        );

      return `
        <tr>
          <td>${escapeHTML(customer.id)}</td>

          <td>
            <strong>
              ${escapeHTML(customer.name)}
            </strong>

            <br />

            <small>
              ${escapeHTML(customer.notes)}
            </small>
          </td>

          <td>${escapeHTML(customer.contact)}</td>
          <td>${transactionCount}</td>
          <td>${formatPeso(grossSpent - refunds)}</td>
        </tr>
      `;
    }).join("") ||
    emptyRow(5, "No customer records.")
  );
}

on("customer-form", "submit", (event) => {
  event.preventDefault();

  state = loadState();

  const name = value("cust-name");
  if (!name) {
    alert("Enter the customer name.");
    return;
  }

  state.customers.push({
    id: generateId("CUST"),
    name,
    contact: value("cust-contact") || "N/A",
    notes: value("cust-notes")
  });

  event.target.reset();
  commit(`Registered customer ${name}`);
});

function renderReports() {
  syncCustomDateVisibility(
    "report-period",
    "report-custom-dates"
  );
  const { period, options } =
    getDateFilterValues(
      "report-period",
      "report-start-date",
      "report-end-date"
    );
  $("pnl-restricted-msg")?.classList.toggle(
    "hidden",
    isOwner
  );
  $("pnl-table-wrap")?.classList.toggle(
    "hidden",
    !isOwner
  );

  setHTML(
    "inventory-report-tbody",
    state.products.map((product) => `
      <tr>
        <td>${escapeHTML(product.sku)}</td>
        <td>
          ${escapeHTML(product.name)}
          (${escapeHTML(product.sizeVariant)})
        </td>
        <td>${escapeHTML(product.category)}</td>
        <td>${product.stock}</td>
        <td>
          ${isOwner
            ? formatPeso(product.unitCost)
            : "Restricted"}
        </td>
        <td>
          ${isOwner
            ? formatPeso(product.stock * product.unitCost)
            : "Restricted"}
        </td>
      </tr>
    `).join("") ||
    emptyRow(6, "No inventory records.")
  );

  if (!isOwner) {
    $("pnl-provisional-banner")
      ?.classList.add("hidden");
    setHTML("pnl-tbody", "");
    return;
  }
  const pnl = computeProfitAndLoss(
    state,
    period,
    options
  );
  $("pnl-provisional-banner")
    ?.classList.toggle(
      "hidden",
      !pnl.isProvisional
    );

  const rows = [
    ["Gross Sales", pnl.grossSales],
    ["Less: Discounts", pnl.discounts],
    ["Less: Sales Returns", pnl.salesReturns],
    ["Net Sales", pnl.netSales],
    ["Cost of Goods Sold", pnl.cogs],
    ["Gross Profit", pnl.grossProfit],
    ["Inventory Losses", pnl.inventoryLosses],
    ["Operating Expenses", pnl.operatingExpenses],
    ["Net Profit / Loss", pnl.netProfit]
  ];

  setHTML(
    "pnl-tbody",
    rows.map(([label, amount]) => `
      <tr>
        <td>${label}</td>
        <td>
          <strong>${formatPeso(amount)}</strong>
        </td>
      </tr>
    `).join("")
  );
}

[
  "report-period",
  "report-start-date",
  "report-end-date"
].forEach((id) => {
  on(id, "change", renderReports);
});

function csvCell(value) {
  let text = String(value ?? "");
  if (/^[=+@\-\t\r]/.test(text)) {
    text = "'" + text;
  }
  return `"${text.replace(/"/g, '""')}"`;
}

on("export-report-btn", "click", () => {
  state = loadState();
  const { period, options } =
    getDateFilterValues(
      "report-period",
      "report-start-date",
      "report-end-date"
    );
  const rows = [
    ["CCMC RTW SHOP"],
    ["Generated", localDate()],
    ["Period", period],
    []
  ];

  if (isOwner) {
    const pnl = computeProfitAndLoss(
      state,
      period,
      options
    );
    rows.push(
      ["PROFIT AND LOSS"],
      ["Description", "Amount"],
      ["Gross Sales", pnl.grossSales],
      ["Discounts", pnl.discounts],
      ["Sales Returns", pnl.salesReturns],
      ["Net Sales", pnl.netSales],
      ["COGS", pnl.cogs],
      ["Gross Profit", pnl.grossProfit],
      ["Inventory Losses", pnl.inventoryLosses],
      ["Operating Expenses", pnl.operatingExpenses],
      ["Net Profit", pnl.netProfit],
      []
    );
  }

  rows.push([
    "SKU",
    "Product",
    "Category",
    "Size",
    "Stock",
    "Selling Price",
    ...(isOwner ? ["Unit Cost"] : [])
  ]);

  state.products.forEach((product) => {
    rows.push([
      product.sku,
      product.name,
      product.category,
      product.sizeVariant,
      product.stock,
      product.sellingPrice,
      ...(isOwner ? [product.unitCost] : [])
    ]);
  });

  const csv = rows
    .map(
      (row) => row.map(csvCell).join(",")
    )
    .join("\n");
  const blob = new Blob(
    ["\uFEFF", csv],
    { type: "text/csv;charset=utf-8;" }
  );
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `CCMC_Report_${localDate()}.csv`;
  link.click();
  setTimeout(
    () => URL.revokeObjectURL(url),
    1000
  );
  commit("Exported system report");
});

function configureUserForm() {
  const idInput =
    $("new-user-id") ||
    $("new-user-username");
  if (idInput) {
    idInput.type = "text";
    idInput.inputMode = "numeric";
    idInput.pattern = "[0-9]+";
    idInput.placeholder = "Enter identification number";
    idInput.required = true;

    const label = document.querySelector(
      `label[for="${idInput.id}"]`
    );
    if (label) {
      label.textContent = "Identification Number";
    }
  }

  const passwordInput = $("new-user-password");
  if (passwordInput) {
    passwordInput.required = false;
    passwordInput.disabled = true;
    passwordInput.closest(".form-group")
      ?.classList.add("hidden");
  }
}

function renderUsersAndAudit() {
  if (!isOwner) {
    setHTML("users-tbody", "");
    setHTML("audit-tbody", "");
    return;
  }

  setHTML(
    "users-tbody",
    state.users.map((user, index) => `
      <tr>
        <td>${escapeHTML(user.name)}</td>
        <td>${escapeHTML(user.userId)}</td>
        <td>${escapeHTML(user.role)}</td>
        <td>
          <span class="badge ${
            user.active
              ? "badge-success"
              : "badge-danger"
          }">
            ${user.active ? "Active" : "Inactive"}
          </span>
        </td>

        <td>
          <button
            type="button"
            class="btn btn-secondary btn-sm"
            data-user-index="${index}"
            ${user.id === session.id ? "disabled" : ""}
          >
            ${user.active ? "Deactivate" : "Activate"}
          </button>
        </td>
      </tr>
    `).join("")
  );

  $("users-tbody")
    ?.querySelectorAll("[data-user-index]")
    .forEach((button) => {
      button.addEventListener("click", () => {
        const user =
          state.users[Number(button.dataset.userIndex)];
        if (user) toggleUserStatus(user.id);
      });
    });

  setHTML(
    "audit-tbody",
    state.auditTrail.slice(0, 100)
      .map((record) => `
        <tr>
          <td>${escapeHTML(record.timestamp)}</td>
          <td>${escapeHTML(record.actor)}</td>
          <td>${escapeHTML(record.role)}</td>
          <td>${escapeHTML(record.action)}</td>
        </tr>
      `).join("") ||
      emptyRow(4, "No activity recorded.")
  );
}

on("user-form", "submit", (event) => {
  event.preventDefault();

  if (!ownerRequired()) return;
  state = loadState();
  const name = value("new-user-name");
  const userId = firstValue(
    "new-user-id",
    "new-user-username"
  );

  const role = value("new-user-role");
  if (!name || !/^\d+$/.test(userId)) {
    alert("Enter a name and valid numeric ID.");
    return;
  }
  if (!["Owner", "Staff"].includes(role)) {
    alert("Invalid user role.");
    return;
  }
  if (
    state.users.some(
      (user) => String(user.userId) === userId
    )
  ) {
    alert("This ID number already exists.");
    return;
  }

  state.users.push({
    id: generateId("USR"),
    userId,
    username: userId,
    name,
    role,
    active: true
  });

  event.target.reset();
  commit(
    `Created ${role} account: ${name} (${userId})`
  );
  alert("User account created successfully.");
});

function toggleUserStatus(id) {
  if (!ownerRequired()) return;

  state = loadState();
  const user = state.users.find(
    (record) => record.id === id
  );
  if (!user || user.id === session.id) {
    alert("You cannot deactivate your own account.");
    return;
  }
  const action =
    user.active ? "deactivate" : "activate";
  if (
    !confirm(`Do you want to ${action} ${user.name}?`)
  ) {
    return;
  }

  user.active = !user.active;
  commit(
    `${user.active ? "Activated" : "Deactivated"} ` +
    `account ${user.userId}`
  );
}

function renderSettings() {
  if ($("low-stock-threshold")) {
    $("low-stock-threshold").value =
      state.lowStockThreshold;
  }
}

on("settings-form", "submit", (event) => {
  event.preventDefault();

  if (!ownerRequired()) return;
  const threshold =
    number("low-stock-threshold");
  if (
    !Number.isInteger(threshold) ||
    threshold < 0
  ) {
    alert("Enter a valid low-stock threshold.");
    return;
  }
  state = loadState();
  state.lowStockThreshold = threshold;
  commit(
    `Updated low-stock threshold to ${threshold}`
  );
  setText(
    "settings-feedback",
    "Settings saved successfully."
  );
});

if ($("reset-demo-btn")) {
  $("reset-demo-btn").disabled = true;
  $("reset-demo-btn").title =
    "System reset disabled to protect business records.";
}

function renderAll() {
  state = loadState();
  renderDashboard();
  renderCheckoutModule();
  renderProducts();
  populateSalesAndInventoryDropdowns();
  renderSalesLedger();
  renderStockHistory();
  renderReports();
  renderCustomers();
  renderUsersAndAudit();
  renderSettings();
}

createPaymentFields();
configureUserForm();
initShell();
