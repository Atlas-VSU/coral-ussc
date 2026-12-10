import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildAtomicClearancePatch,
  computeExpectedBlockingStateFromFineItem,
  getValidBlockingItems,
  normalizeSemester,
  resolveAuthoritativeTerm,
} from "../clearanceSyncUtils";
import {
  deriveClearanceStatusFromBlockingItems,
  isValidBlockingItem,
} from "@/features/organization/fines/utils/fineComputations";

describe("normalizeSemester", () => {
  it("strips trailing Semester suffix case-insensitively", () => {
    assert.equal(normalizeSemester("1st"), "1st");
    assert.equal(normalizeSemester("1st Semester"), "1st");
    assert.equal(normalizeSemester(" 2nd semester "), "2nd");
  });
});

describe("resolveAuthoritativeTerm", () => {
  it("prefers the document's own academicYear and semester over UI fallback term", () => {
    const resolved = resolveAuthoritativeTerm(
      { academicYear: "2026-2027", semester: "1st Semester" },
      { AY: "2025-2026", semester: "2nd" }
    );
    assert.deepEqual(resolved, { AY: "2026-2027", semester: "1st" });
  });

  it("falls back when document term fields are absent", () => {
    const resolved = resolveAuthoritativeTerm(
      { academicYear: "", semester: "" },
      { AY: "2026-2027", semester: "1st" }
    );
    assert.deepEqual(resolved, { AY: "2026-2027", semester: "1st" });
  });

  it("returns null when neither source provides a complete term", () => {
    assert.equal(resolveAuthoritativeTerm(null, null), null);
  });
});

describe("computeExpectedBlockingStateFromFineItem", () => {
  it("marks paid or waived items as balance 0 and paid", () => {
    assert.deepEqual(
      computeExpectedBlockingStateFromFineItem({ amount: 50, isPaid: true, isWaived: false, isPending: false }),
      { balance: 0, status: "paid", pendingReview: false }
    );
    assert.deepEqual(
      computeExpectedBlockingStateFromFineItem({ amount: 50, isPaid: false, isWaived: true, isPending: true }),
      { balance: 0, status: "paid", pendingReview: false }
    );
  });

  it("preserves unpaid and pendingReview state for unsettled items", () => {
    assert.deepEqual(
      computeExpectedBlockingStateFromFineItem({ amount: 25, isPaid: false, isWaived: false, isPending: true }),
      { balance: 25, status: "unpaid", pendingReview: true }
    );
    assert.deepEqual(
      computeExpectedBlockingStateFromFineItem({ amount: 25, isPaid: false, isWaived: false, isPending: false }),
      { balance: 25, status: "unpaid", pendingReview: false }
    );
  });
});

describe("buildAtomicClearancePatch", () => {
  const now = new Date("2026-12-10T08:00:00.000Z");

  it("clears only the paid item on partial online fine payment without corrupting siblings", () => {
    const clearance = {
      status: "pending",
      clearanceDate: null,
      blockingItems: {
        itemA: {
          type: "fines",
          referenceId: "itemA",
          title: "Event A",
          balance: 50,
          status: "unpaid",
          pendingReview: true,
          isRequiredForClearance: true,
        },
        itemB: {
          type: "fines",
          referenceId: "itemB",
          title: "Event B",
          balance: 50,
          status: "unpaid",
          pendingReview: false,
          isRequiredForClearance: true,
        },
      },
    };

    const patch = buildAtomicClearancePatch(
      clearance,
      { itemA: { balance: 0, status: "paid", pendingReview: false } },
      now
    );

    assert.ok(patch);
    assert.equal(patch["blockingItems.itemA.balance"], 0);
    assert.equal(patch["blockingItems.itemA.status"], "paid");
    assert.equal(patch["blockingItems.itemA.pendingReview"], false);
    assert.equal("blockingItems.itemB.balance" in patch, false);
    assert.equal(patch.status, "not_cleared");
    assert.equal(patch.clearanceDate, null);
    assert.equal(patch.updatedAt, now);
  });

  it("transitions status to cleared and stamps clearanceDate when final required item is settled", () => {
    const clearance = {
      status: "not_cleared",
      clearanceDate: null,
      blockingItems: {
        itemA: {
          type: "fines",
          referenceId: "itemA",
          title: "Event A",
          balance: 0,
          status: "paid",
          pendingReview: false,
          isRequiredForClearance: true,
        },
        itemB: {
          type: "fines",
          referenceId: "itemB",
          title: "Event B",
          balance: 50,
          status: "unpaid",
          pendingReview: false,
          isRequiredForClearance: true,
        },
      },
    };

    const patch = buildAtomicClearancePatch(
      clearance,
      { itemB: { balance: 0, status: "paid", pendingReview: false } },
      now
    );

    assert.ok(patch);
    assert.equal(patch.status, "cleared");
    assert.equal(patch.clearanceDate, now);
  });

  it("preserves paid status when online proof is verified after items were already waived", () => {
    const existingClearanceDate = new Date("2026-12-10T05:22:00.000Z");
    const clearance = {
      status: "cleared",
      clearanceDate: existingClearanceDate,
      blockingItems: {
        itemA: {
          type: "fines",
          referenceId: "itemA",
          title: "Event A",
          balance: 0,
          status: "paid",
          pendingReview: false,
          isRequiredForClearance: true,
        },
      },
    };

    const patch = buildAtomicClearancePatch(
      clearance,
      { itemA: { balance: 0, status: "paid", pendingReview: false } },
      now
    );

    assert.ok(patch);
    assert.equal(patch["blockingItems.itemA.status"], "paid");
    assert.equal(patch.status, "cleared");
    assert.equal(patch.clearanceDate, existingClearanceDate);
  });

  it("ignores keys absent from blockingItems and never creates malformed stubs", () => {
    const clearance = {
      status: "not_cleared",
      clearanceDate: null,
      blockingItems: {
        realFee: {
          type: "fees",
          referenceId: "realFee",
          title: "Membership Fee",
          balance: 50,
          status: "unpaid",
          pendingReview: false,
          isRequiredForClearance: true,
        },
      },
    };

    const patch = buildAtomicClearancePatch(
      clearance,
      { wrongTermFee: { balance: 0, status: "paid", pendingReview: false } },
      now
    );

    assert.equal(patch, null);
  });

  it("flips status from pending back to not_cleared when rejecting a payment", () => {
    const clearance = {
      status: "pending",
      clearanceDate: null,
      blockingItems: {
        itemA: {
          type: "fines",
          referenceId: "itemA",
          title: "Event A",
          balance: 50,
          status: "unpaid",
          pendingReview: true,
          isRequiredForClearance: true,
        },
      },
    };

    const patch = buildAtomicClearancePatch(
      clearance,
      { itemA: { pendingReview: false } },
      now
    );

    assert.ok(patch);
    assert.equal(patch["blockingItems.itemA.pendingReview"], false);
    assert.equal(patch.status, "not_cleared");
    assert.equal(patch.clearanceDate, null);
  });

  it("transitions to cleared when final valid required item is paid despite legacy malformed stub", () => {
    const clearance = {
      status: "not_cleared",
      clearanceDate: null,
      blockingItems: {
        untypedMock: {
          title: "Absence — general assembly",
          balance: 100,
          status: "unpaid",
          isRequiredForClearance: true,
        },
        stubOnlyBalance: {
          balance: 50,
          status: "unpaid",
          isRequiredForClearance: true,
        },
        realFee: {
          type: "fees",
          referenceId: "realFee",
          title: "Membership Fee",
          balance: 50,
          status: "unpaid",
          pendingReview: false,
          isRequiredForClearance: true,
        },
      },
    };

    const patch = buildAtomicClearancePatch(
      clearance,
      { realFee: { balance: 0, status: "paid", pendingReview: false } },
      now
    );

    assert.ok(patch);
    assert.equal(patch["blockingItems.realFee.status"], "paid");
    assert.equal(patch.status, "cleared");
    assert.equal(patch.clearanceDate, now);
  });
});

describe("isValidBlockingItem & deriveClearanceStatusFromBlockingItems", () => {
  it("rejects missing or whitespace-only titles and invalid types", () => {
    assert.equal(isValidBlockingItem(null), false);
    assert.equal(isValidBlockingItem({ type: "fees", title: "   " }), false);
    assert.equal(isValidBlockingItem({ type: "other", title: "Fee" }), false);
    assert.equal(isValidBlockingItem({ title: "No type" }), false);
    assert.equal(isValidBlockingItem({ type: "fees", title: "Membership Fee" }), true);
    assert.equal(isValidBlockingItem({ type: "fines", title: "General Assembly" }), true);
  });

  it("ignores malformed or untyped blockingItems when deriving clearance status", () => {
    const status = deriveClearanceStatusFromBlockingItems({
      untypedUnpaid: {
        title: "Legacy mock fine",
        balance: 100,
        status: "unpaid",
        isRequiredForClearance: true,
      },
      stubUnpaid: {
        balance: 50,
        status: "unpaid",
        isRequiredForClearance: true,
      },
      paidFee: {
        type: "fees",
        title: "Membership Fee",
        balance: 0,
        status: "paid",
        pendingReview: false,
        isRequiredForClearance: true,
      },
    });

    assert.equal(status, "cleared");
  });
});

describe("getValidBlockingItems", () => {
  it("filters out malformed stubs and untyped entries while normalizing referenceId", () => {
    const items = getValidBlockingItems({
      stubPaid: { balance: 0, status: "paid", pendingReview: false } as any,
      stubPending: { pendingReview: true } as any,
      untypedMock: { title: "Absence — general assembly", balance: 100, status: "unpaid", isRequiredForClearance: true } as any,
      feeWithoutRef: {
        type: "fees",
        title: "Membership Fee",
        balance: 50,
        status: "unpaid",
        pendingReview: false,
        isRequiredForClearance: true,
      } as any,
      validFine: {
        type: "fines",
        referenceId: "validFine",
        parentFineId: "fineParent1",
        title: "Event A",
        balance: 25,
        status: "unpaid",
        pendingReview: false,
        isRequiredForClearance: true,
      } as any,
    });

    assert.equal(items.length, 2);
    assert.equal(items[0].key, "feeWithoutRef");
    assert.equal(items[0].referenceId, "feeWithoutRef");
    assert.equal(items[1].key, "validFine");
    assert.equal(items[1].referenceId, "validFine");
  });

  it("returns an empty array for null or undefined blockingItems", () => {
    assert.deepEqual(getValidBlockingItems(null), []);
    assert.deepEqual(getValidBlockingItems(undefined), []);
  });
});
