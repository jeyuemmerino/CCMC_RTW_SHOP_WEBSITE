const STORAGE_KEY = "ccmc_rtw_system_clean_v1";

const DEFAULT_STATE = {
  lowStockThreshold: 8,

  users: [
    {
      id: "USR-01",
      userId: "100001",
      name: "Myla Astillero",
      username: "owner",
      role: "Owner",
      active: true
    },
    {
      id: "USR-02",
      userId: "200001",
      name: "Floor Staff 1",
      username: "staff",
      role: "Staff",
      active: true
    }
  ],

  products: [],

  customers: [
    {
      id: "CUST-001",
      name: "Walk-in Customer",
      contact: "N/A",
      notes: "Default walk-in profile"
    }
  ],

  sales: [],
  stockLogs: [],
  returns: [],
  inventoryLosses: [],
  expenses: [],
  auditTrail: [],
  receipts: []
};

function saveState(state) {
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify(state)
  );
}

function loadState() {
  const raw = localStorage.getItem(STORAGE_KEY);

  const state = raw
    ? JSON.parse(raw)
    : structuredClone(DEFAULT_STATE);
  for (const key of Object.keys(DEFAULT_STATE)) {
    if (state[key] === undefined) {
      state[key] = structuredClone(DEFAULT_STATE[key]);
    }
  }

  const usedIds = new Set(
    state.users
      .filter((user) => user.userId)
      .map((user) => String(user.userId))
  );

  for (const user of state.users) {
    if (!user.userId) {
      let nextId =
        user.role === "Owner" ? 100001 : 200001;

      while (usedIds.has(String(nextId))) {
        nextId++;
      }

      user.userId = String(nextId);
      usedIds.add(user.userId);
    }

    user.userId = String(user.userId);

    user.username ||= user.userId;

    delete user.password;
  }

  if (JSON.stringify(state) !== raw) {
    saveState(state);
  }

  return state;
}

function logAudit(state, actor, role, action) {
  state.auditTrail.unshift({
    id: crypto.randomUUID(),
    timestamp: new Date().toLocaleString(),
    actor,
    role,
    action
  });
}

function formatPeso(amount) {
  const number = Number(amount) || 0;

  return (
    "₱" +
    number.toLocaleString("en-PH", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    })
  );
}

function localDate(date = new Date()) {
  const year = date.getFullYear();

  const month = String(
    date.getMonth() + 1
  ).padStart(2, "0");

  const day = String(
    date.getDate()
  ).padStart(2, "0");

  return `${year}-${month}-${day}`;
}

function computeWeightedAverageCost(
  existingQty,
  existingCost,
  newQty,
  newCost
) {
  const totalQty =
    Number(existingQty) + Number(newQty);

  if (totalQty <= 0) {
    return Number(existingCost);
  }

  const existingValue =
    Number(existingQty) * Number(existingCost);

  const newValue =
    Number(newQty) * Number(newCost);

  return (
    (existingValue + newValue) / totalQty
  );
}

function isDateInPeriod(
  date,
  period = "all",
  options = {}
) {
  if (!period || period === "all") {
    return true;
  }

  if (!date) {
    return false;
  }

  const today = new Date();
  const end = localDate(today);

  if (period === "custom") {
    const { startDate, endDate } = options;

    return (
      (!startDate || date >= startDate) &&
      (!endDate || date <= endDate)
    );
  }

  if (period === "daily") {
    return date === end;
  }

  if (period === "weekly") {
    today.setDate(today.getDate() - 6);

    return (
      date >= localDate(today) &&
      date <= end
    );
  }

  if (period === "monthly") {
    return (
      date.slice(0, 7) === end.slice(0, 7) &&
      date <= end
    );
  }

  return false;
}

function computeProfitAndLoss(
  state,
  period = "all",
  options = {}
) {
  const inPeriod = (record) =>
    isDateInPeriod(
      record.date,
      period,
      options
    );

  const activeSales = state.sales.filter(
    (sale) =>
      sale.status !== "Voided" &&
      inPeriod(sale)
  );

  const periodReturns = state.returns.filter(
    (record) =>
      inPeriod(record) &&
      state.sales.some(
        (sale) =>
          sale.id === record.saleId &&
          sale.status !== "Voided"
      )
  );

  const periodLosses =
    state.inventoryLosses.filter(inPeriod);

  const periodExpenses =
    state.expenses.filter(inPeriod);

  function sum(records, callback) {
    return records.reduce(
      (total, record) =>
        total + (Number(callback(record)) || 0),
      0
    );
  }

  const grossSales = sum(
    activeSales,
    (sale) => sale.unitPrice * sale.qty
  );

  const discounts = sum(
    activeSales,
    (sale) => sale.discount
  );

  const salesReturns = sum(
    periodReturns,
    (record) => record.refundAmount
  );

  const netSales =
    grossSales - discounts - salesReturns;

  const rawCogs = sum(
    activeSales,
    (sale) => sale.unitCostAtSale * sale.qty
  );

  const returnedCostReversal = sum(
    periodReturns,
    (record) => record.unitCost * record.qty
  );

  const cogs =
    rawCogs - returnedCostReversal;

  const grossProfit =
    netSales - cogs;

  const damagedReturnLosses = sum(
    periodReturns.filter(
      (record) => !record.resalable
    ),
    (record) => record.unitCost * record.qty
  );

  const recordedLosses = sum(
    periodLosses,
    (record) => record.lossAmount
  );

  const inventoryLosses =
    damagedReturnLosses + recordedLosses;

  const operatingExpenses = sum(
    periodExpenses,
    (expense) => expense.amount
  );

  const netProfit =
    grossProfit -
    inventoryLosses -
    operatingExpenses;

  function computeMargin(amount) {
    return netSales > 0
      ? ((amount / netSales) * 100).toFixed(1) + "%"
      : "N/A";
  }

  const grossMargin =
    computeMargin(grossProfit);

  const netMargin =
    computeMargin(netProfit);

  const expenseCategories = new Set(
    periodExpenses.map(
      (expense) =>
        String(expense.category).toLowerCase()
    )
  );

  const isProvisional = !(
    expenseCategories.has("rent") &&
    expenseCategories.has("utilities")
  );

  return {
    grossSales,
    discounts,
    salesReturns,
    netSales,
    cogs,
    grossProfit,
    grossMargin,
    inventoryLosses,
    operatingExpenses,
    netProfit,
    netMargin,
    isProvisional
  };
}
