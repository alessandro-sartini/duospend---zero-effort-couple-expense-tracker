import fs from 'fs';
import os from 'os';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { createSqliteDatabase, type SqliteDatabaseHandle } from '../server/database';
import { sanitizeExpenseRecord, sanitizeProfileRecord } from '../server/utils/sanitizers';
import { formatCompactSplitLabel, formatSplitLabel } from '../src/constants/categories';
import { sanitizeAndMigrateProfile } from '../src/services/profile-sanitizer';
import {
  buildTrustedContactsList,
  dedupeTrustedContacts,
  deriveReimbursementDraft,
  filterCoupleExpenses,
  getReimbursedAmount,
  getReimbursementStatus,
  getRemainingReimbursement,
  resolveForOthersFields,
  summarizeForOthersExpenses,
  toggleExpenseReimbursed,
} from '../src/services/reimbursement';
import type { CoupleProfile, Expense } from '../src/types';

function makeForOthersExpense(overrides: Partial<Expense> = {}): Expense {
  return {
    id: overrides.id ?? 'exp-other-1',
    title: overrides.title ?? 'eBike Mamma',
    amount: overrides.amount ?? 999,
    currency: overrides.currency ?? 'EUR',
    date: overrides.date ?? '2026-11-10',
    category: overrides.category ?? 'Trasporti',
    payer: overrides.payer ?? 'user',
    splitType: 'for_others',
    forWhom: overrides.forWhom ?? 'Mamma',
    source: overrides.source ?? 'manual',
    ...overrides,
  };
}

describe('Spese per altri (for_others), rimborsi e cerchia fidata', () => {
  const tempDirs: string[] = [];
  const handles: SqliteDatabaseHandle[] = [];

  afterEach(() => {
    while (handles.length > 0) {
      handles.pop()?.close();
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('calcola stato rimborso, acconti parziali, toggle 1-tap e riepiloghi per persona', () => {
    const pendingExp = makeForOthersExpense({ id: 'e1', amount: 999, forWhom: 'Mamma' });
    expect(getReimbursementStatus(pendingExp)).toBe('pending');
    expect(getReimbursedAmount(pendingExp)).toBe(0);
    expect(getRemainingReimbursement(pendingExp)).toBe(999);

    const partialExp = makeForOthersExpense({
      id: 'e2',
      amount: 999,
      forWhom: ' mamma ',
      reimbursementStatus: 'partial',
      reimbursedAmount: 400,
    });
    expect(getReimbursementStatus(partialExp)).toBe('partial');
    expect(getReimbursedAmount(partialExp)).toBe(400);
    expect(getRemainingReimbursement(partialExp)).toBe(599);

    const toggledDone = toggleExpenseReimbursed(partialExp, '2026-12-01');
    expect(toggledDone.reimbursementStatus).toBe('reimbursed');
    expect(toggledDone.reimbursedAmount).toBe(999);
    expect(toggledDone.reimbursedAt).toBe('2026-12-01');

    const toggledBack = toggleExpenseReimbursed(toggledDone);
    expect(toggledBack.reimbursementStatus).toBe('pending');
    expect(toggledBack.reimbursedAmount).toBeUndefined();
    expect(toggledBack.reimbursedAt).toBeUndefined();

    const summary = summarizeForOthersExpenses([
      pendingExp,
      partialExp,
      toggledDone,
      {
        id: 'couple-1',
        title: 'Spesa coppia',
        amount: 50,
        currency: 'EUR',
        date: '2026-11-10',
        category: 'Spesa',
        payer: 'user',
        splitType: '50_50',
        source: 'manual',
      },
    ]);

    expect(summary.totalCount).toBe(3);
    expect(summary.openCount).toBe(2);
    expect(summary.reimbursedCount).toBe(1);
    expect(summary.totalAdvanced).toBe(2997);
    expect(summary.totalReimbursed).toBe(1399);
    expect(summary.totalRemaining).toBe(1598);
    expect(summary.byPerson).toHaveLength(1);
    expect(summary.byPerson[0]).toMatchObject({
      name: 'Mamma',
      key: 'mamma',
      openCount: 2,
      totalCount: 3,
      remaining: 1598,
    });

    expect(formatSplitLabel(pendingExp)).toBe('Per Mamma');
    expect(formatCompactSplitLabel(pendingExp)).toBe('Per Mamma');
    expect(formatSplitLabel(makeForOthersExpense({ forWhom: '' }))).toBe('Per altri');
  });

  it('costruisce la cerchia fidata unendo contatti salvati e storico senza duplicati case-insensitive', () => {
    const list = buildTrustedContactsList(
      { trustedContacts: ['Mamma', 'Papà'] },
      [
        makeForOthersExpense({ forWhom: 'mamma' }),
        makeForOthersExpense({ id: 'e2', forWhom: 'Marco' }),
      ]
    );
    expect(list).toEqual(['Mamma', 'Papà', 'Marco']);

    expect(
      dedupeTrustedContacts(['  Mamma ', 'mamma', 'X', 123, 'Zio  Gianni'])
    ).toEqual(['Mamma', 'Zio Gianni']);
  });

  it('risolve e normalizza i campi for_others e la bozza modale in modo coerente', () => {
    expect(
      resolveForOthersFields({
        amount: 999,
        forWhom: '  Mamma ',
        reimbursementStatus: 'pending',
        reimbursedAmount: 200, // esplicitamente pending: ignora acconto residuo
      })
    ).toEqual({
      forWhom: 'Mamma',
      reimbursementStatus: 'pending',
    });

    expect(
      resolveForOthersFields({
        amount: 999,
        forWhom: 'Mamma',
        reimbursementStatus: 'partial',
        reimbursedAmount: 1000, // >= totale -> promosso a reimbursed
        defaultReimbursedAt: '2026-12-08',
      })
    ).toEqual({
      forWhom: 'Mamma',
      reimbursementStatus: 'reimbursed',
      reimbursedAmount: 999,
      reimbursedAt: '2026-12-08',
    });

    expect(
      deriveReimbursementDraft(
        makeForOthersExpense({
          amount: 999,
          reimbursementStatus: 'reimbursed',
          reimbursedAmount: 999,
          reimbursedAt: '2026-12-01',
        }),
        '2026-12-08'
      )
    ).toEqual({
      forWhom: 'Mamma',
      reimbursementStatus: 'reimbursed',
      reimbursedAmountInput: '',
      reimbursedAt: '2026-12-01',
    });

    expect(
      deriveReimbursementDraft(
        makeForOthersExpense({
          amount: 999,
          reimbursementStatus: 'partial',
          reimbursedAmount: 450,
        }),
        '2026-12-08'
      )
    ).toEqual({
      forWhom: 'Mamma',
      reimbursementStatus: 'partial',
      reimbursedAmountInput: '450',
      reimbursedAt: '2026-12-08',
    });

    const coupleOnly = filterCoupleExpenses([
      makeForOthersExpense({ id: 'o1' }),
      {
        id: 'c1',
        title: 'Spesa',
        amount: 20,
        currency: 'EUR',
        date: '2026-11-10',
        category: 'Spesa',
        payer: 'user',
        splitType: '50_50',
        source: 'manual',
      },
    ]);
    expect(coupleOnly.map((e) => e.id)).toEqual(['c1']);
  });

  it('sanitizza spese for_others e trustedContacts su server e client, inclusa pulizia quando cambia splitType', () => {
    const clampedPartial = sanitizeExpenseRecord({
      id: 's1',
      title: 'Anticipo',
      amount: 100,
      currency: 'EUR',
      date: '2026-11-10',
      category: 'Altro',
      payer: 'user',
      splitType: 'for_others',
      forWhom: '  Mamma  ',
      reimbursementStatus: 'partial',
      reimbursedAmount: 150, // oltre il totale -> normalizzato a reimbursed
    });
    expect(clampedPartial?.reimbursementStatus).toBe('reimbursed');
    expect(clampedPartial?.reimbursedAmount).toBe(100);
    expect(clampedPartial?.forWhom).toBe('Mamma');

    const strippedCouple = sanitizeExpenseRecord({
      id: 's2',
      title: 'Spesa coppia',
      amount: 50,
      currency: 'EUR',
      date: '2026-11-10',
      category: 'Spesa',
      payer: 'user',
      splitType: '50_50',
      forWhom: 'Mamma',
      reimbursementStatus: 'pending',
      reimbursedAmount: 20,
      reimbursedAt: '2026-11-11',
    });
    expect(strippedCouple?.forWhom).toBeUndefined();
    expect(strippedCouple?.reimbursementStatus).toBeUndefined();
    expect(strippedCouple?.reimbursedAmount).toBeUndefined();
    expect(strippedCouple?.reimbursedAt).toBeUndefined();

    const baseProfile: CoupleProfile = {
      userName: 'A',
      partnerName: 'B',
      monthlyBudget: 2500,
      currency: 'EUR',
      trustedContacts: ['Mamma', 'Marco'],
    };
    const clearedProfile = sanitizeProfileRecord(
      { ...baseProfile, trustedContacts: [] },
      baseProfile,
      ''
    );
    expect(clearedProfile.trustedContacts).toBeUndefined();

    const migrated = sanitizeAndMigrateProfile({
      userName: 'A',
      partnerName: 'B',
      monthlyBudget: 2500,
      currency: 'EUR',
      trustedContacts: ['  Mamma ', 'mamma', 'X', 'Zio Gianni'],
    });
    expect(migrated.trustedContacts).toEqual(['Mamma', 'Zio Gianni']);
  });

  it('persiste e migra in SQLite i nuovi campi for_others e trustedContacts su DB preesistenti', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'duospend-for-others-'));
    tempDirs.push(dir);
    const dbFile = path.join(dir, 'legacy.sqlite');

    // Crea uno schema precedente privo delle nuove colonne
    const rawDb = new DatabaseSync(dbFile);
    rawDb.exec(`
      CREATE TABLE expenses (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        amount REAL NOT NULL,
        currency TEXT NOT NULL,
        date TEXT NOT NULL,
        category TEXT NOT NULL,
        payer TEXT NOT NULL,
        split_type TEXT NOT NULL,
        custom_split_ratio REAL,
        source TEXT NOT NULL,
        source_reference TEXT,
        notes TEXT,
        receipt_url TEXT,
        items_json TEXT,
        tax REAL,
        position INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE profile (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        user_name TEXT NOT NULL,
        partner_name TEXT NOT NULL,
        monthly_budget REAL NOT NULL,
        currency TEXT NOT NULL,
        wedding_budget_goal REAL,
        user_email TEXT NOT NULL DEFAULT '',
        partner_email TEXT NOT NULL DEFAULT '',
        category_budgets_json TEXT,
        last_updated TEXT NOT NULL
      );
      INSERT INTO profile (id, user_name, partner_name, monthly_budget, currency, last_updated)
      VALUES (1, 'Ale', 'Bea', 2500, 'EUR', '2026-11-01T00:00:00.000Z');
    `);
    rawDb.close();

    const handle = createSqliteDatabase({ dbFile, legacyJsonFile: undefined });
    handles.push(handle);

    const ebike = makeForOthersExpense({
      id: 'exp-ebike',
      amount: 999,
      forWhom: 'Mamma',
      reimbursementStatus: 'partial',
      reimbursedAmount: 500,
    });
    const current = handle.readDatabase();
    const updated = handle.writeDatabase({
      expenses: [ebike],
      profile: {
        ...current.profile,
        trustedContacts: ['Mamma', 'Papà'],
      },
    });

    expect(updated.profile.trustedContacts).toEqual(['Mamma', 'Papà']);
    expect(updated.expenses).toHaveLength(1);
    expect(updated.expenses[0]).toMatchObject({
      id: 'exp-ebike',
      splitType: 'for_others',
      forWhom: 'Mamma',
      reimbursementStatus: 'partial',
      reimbursedAmount: 500,
    });
  });
});
