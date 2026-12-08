import React from 'react';
import { Check, Clock } from 'lucide-react';
import { formatCurrency } from '../../constants/categories';
import {
  getReimbursementStatus,
  getRemainingReimbursement,
  isForOthersExpense,
} from '../../services/reimbursement';
import type { Expense } from '../../types';

interface ReimbursementBadgeProps {
  expense: Pick<
    Expense,
    | 'splitType'
    | 'amount'
    | 'currency'
    | 'reimbursementStatus'
    | 'reimbursedAmount'
    | 'reimbursedAt'
  >;
  compact?: boolean;
}

export const ReimbursementBadge: React.FC<ReimbursementBadgeProps> = ({
  expense,
  compact = false,
}) => {
  if (!isForOthersExpense(expense)) return null;
  const status = getReimbursementStatus(expense);
  if (!status) return null;

  if (status === 'reimbursed') {
    return (
      <span
        title={
          expense.reimbursedAt
            ? `Restituita il ${expense.reimbursedAt}`
            : 'Restituita completamente'
        }
        className="inline-flex shrink-0 items-center gap-1 rounded-md border border-emerald-500/25 bg-emerald-500/12 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700"
      >
        {!compact && <Check className="h-2.5 w-2.5" aria-hidden="true" />}
        <span>Restituito</span>
      </span>
    );
  }

  if (status === 'partial') {
    const remaining = getRemainingReimbursement(expense);
    return (
      <span
        title={`Restano ${formatCurrency(remaining, expense.currency)}`}
        className="inline-flex shrink-0 items-center gap-1 rounded-md border border-amber-500/30 bg-amber-500/12 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800"
      >
        {!compact && <Clock className="h-2.5 w-2.5" aria-hidden="true" />}
        <span>
          {compact
            ? `Restano ${formatCurrency(remaining, expense.currency)}`
            : `Restituito parziale · restano ${formatCurrency(remaining, expense.currency)}`}
        </span>
      </span>
    );
  }

  return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-amber-500/30 bg-amber-500/12 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
      {!compact && <Clock className="h-2.5 w-2.5" aria-hidden="true" />}
      <span>Da incassare</span>
    </span>
  );
};
