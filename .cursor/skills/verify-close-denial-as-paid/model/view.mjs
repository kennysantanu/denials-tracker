export const title = "Close denial as paid";

export const colors = {
  Open: "blue",
  "Closing race": "orange",
  "Paid closed": "teal",
  "Broken closed": "pink",
  Reopened: "tan",
};

export const state = (v) => {
  const mid = Object.values(v.pc).some((p) => p !== "idle");
  if (!v.isClosed && v.closeSuccesses === 0) {
    return mid ? "Open, edit in flight" : "Open";
  }
  if (!v.isClosed && v.closeSuccesses > 0) {
    return mid ? "Reopened, edit in flight" : "Reopened after paid close";
  }
  if (v.isClosed && v.paidAmount === 1 && v.hasPaidLabel) {
    return mid ? "Paid closed, edit in flight" : "Paid closed";
  }
  if (v.isClosed) {
    return mid ? "Closed inconsistent, edit in flight" : "Closed without Paid";
  }
  return "Other";
};

export const group = (v) => {
  const mid = Object.values(v.pc).some((p) => p !== "idle");
  if (!v.isClosed && v.closeSuccesses === 0) return mid ? "Closing race" : "Open";
  if (!v.isClosed && v.closeSuccesses > 0) return "Reopened";
  if (v.isClosed && v.paidAmount === 1 && v.hasPaidLabel) {
    return mid ? "Closing race" : "Paid closed";
  }
  if (v.isClosed) return "Broken closed";
  return "Open";
};

export const step = (action, from, to) => {
  if (action.startsWith("CloseAsPaid")) {
    if (from.isClosed) return "close as paid [already closed]";
    return "close as paid succeeds";
  }
  if (action.startsWith("UpdateRow")) return "edit denial row";
  if (action.startsWith("DeleteLabels")) return "clear denial labels";
  if (action.startsWith("InsertLabels")) {
    return to.hasPaidLabel ? "write labels including Paid" : "write labels without Paid";
  }
  if (action === "Done") return null;
  return action;
};
