import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  Download,
  Edit3,
  GitMerge,
  Plane,
  Receipt,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import {
  formatCompactSplitLabel,
  formatCurrency,
  formatShortExpenseDate,
  formatSplitLabel,
  getActiveCategories,
} from '../constants/categories';
import {
  getReimbursementStatus,
  getRemainingReimbursement,
  isForOthersExpense,
  normalizeForWhomKey,
  summarizeForOthersExpenses,
} from '../services/reimbursement';
import { CoupleProfile, Expense, SavingGoal, TripProject } from '../types';
import type { SwipeOpenSide } from '../utils/swipeGestures';
import { CategoryBadge } from './ui/CategoryBadge';
import { ConfirmDialog } from './ui/ConfirmDialog';
import { ReimbursementBadge } from './ui/ReimbursementBadge';
import { RowActionMenu, type RowActionMenuItem } from './ui/RowActionMenu';
import { SourceBadge } from './ui/SourceBadge';
import { SwipeableActionRow } from './ui/SwipeableActionRow';
import { triggerLightHaptic } from '../utils/mobileFeedback';

function escapeCsvCell(value: string | number): string {
  const raw = String(value ?? '');
  const guarded = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${guarded.replace(/"/g, '""')}"`;
}

export type ExpenseListScopeFilter =
  | 'all'
  | 'couple'
  | 'for_others'
  | 'pending_reimbursement';

interface ExpenseListProps {
  expenses: Expense[];
  profile: CoupleProfile;
  goals?: SavingGoal[];
  trips?: TripProject[];
  onEditExpense: (expense: Expense) => void;
  onDeleteExpense: (id: string) => void;
  onToggleReimbursed?: (expense: Expense) => void;
  onMergeDuplicateExpense?: (duplicateExpenseId: string, candidateExpenseId: string) => void;
  onDismissDuplicateExpense?: (expenseId: string) => void;
  onOpenScanReceipt: () => void;
  onlyZeroAmount?: boolean;
  onClearZeroAmountFilter?: () => void;
  initialScopeFilter?: ExpenseListScopeFilter | null;
  onConsumeInitialScopeFilter?: () => void;
}

const EXPENSE_MONTH_OPTIONS = [
  { value: 1, label: 'Gennaio' },
  { value: 2, label: 'Febbraio' },
  { value: 3, label: 'Marzo' },
  { value: 4, label: 'Aprile' },
  { value: 5, label: 'Maggio' },
  { value: 6, label: 'Giugno' },
  { value: 7, label: 'Luglio' },
  { value: 8, label: 'Agosto' },
  { value: 9, label: 'Settembre' },
  { value: 10, label: 'Ottobre' },
  { value: 11, label: 'Novembre' },
  { value: 12, label: 'Dicembre' },
];

export const ExpenseList: React.FC<ExpenseListProps> = ({
  expenses,
  profile,
  goals = [],
  trips = [],
  onEditExpense,
  onDeleteExpense,
  onToggleReimbursed,
  onMergeDuplicateExpense,
  onDismissDuplicateExpense,
  onOpenScanReceipt,
  onlyZeroAmount = false,
  onClearZeroAmountFilter,
  initialScopeFilter = null,
  onConsumeInitialScopeFilter,
}) => {
  const currentYear = new Date().getFullYear();
  const expenseById = React.useMemo(
    () => new Map(expenses.map((item) => [item.id, item])),
    [expenses]
  );
  const tripNameById = React.useMemo(
    () => new Map(trips.map((trip) => [trip.id, trip.name])),
    [trips]
  );
  const availableYears = React.useMemo(() => {
    const years = new Set<number>([currentYear]);
    for (const exp of expenses) {
      const y = Number(exp.date.slice(0, 4));
      if (Number.isInteger(y) && y >= 2000 && y <= 2100) {
        years.add(y);
      }
    }
    return [...years].sort((a, b) => b - a);
  }, [expenses, currentYear]);
  const filterCategories = React.useMemo(() => {
    const active = getActiveCategories(profile, goals);
    const seen = new Set(active);
    const extraFromHistory: string[] = [];
    for (const exp of expenses) {
      if (exp.category && !seen.has(exp.category)) {
        seen.add(exp.category);
        extraFromHistory.push(exp.category);
      }
    }
    return [...active, ...extraFromHistory];
  }, [profile, goals, expenses]);
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedYear, setSelectedYear] = useState<number | 'all'>(currentYear);
  const [selectedMonth, setSelectedMonth] = useState<number | 'all'>('all');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [selectedPayer, setSelectedPayer] = useState<string>('all');
  const [scopeFilter, setScopeFilter] = useState<ExpenseListScopeFilter>('all');
  const [selectedForWhom, setSelectedForWhom] = useState<string>('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [expensePendingDelete, setExpensePendingDelete] = useState<Expense | null>(null);
  const [openSwipe, setOpenSwipe] = useState<{
    id: string;
    side: Exclude<SwipeOpenSide, null>;
  } | null>(null);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [csvExported, setCsvExported] = useState(false);

  const forOthersSummary = useMemo(
    () => summarizeForOthersExpenses(expenses),
    [expenses]
  );

  useEffect(() => {
    if (!initialScopeFilter) return;
    setScopeFilter(initialScopeFilter);
    setSelectedForWhom('all');
    if (
      initialScopeFilter === 'pending_reimbursement' ||
      initialScopeFilter === 'for_others'
    ) {
      setSelectedYear('all');
      setSelectedMonth('all');
    }
    onConsumeInitialScopeFilter?.();
  }, [initialScopeFilter, onConsumeInitialScopeFilter]);

  useEffect(() => {
    if (forOthersSummary.totalCount === 0 && (scopeFilter !== 'all' || selectedForWhom !== 'all')) {
      setScopeFilter('all');
      setSelectedForWhom('all');
      return;
    }
    if (scopeFilter === 'pending_reimbursement' && forOthersSummary.openCount === 0) {
      setScopeFilter(forOthersSummary.totalCount > 0 ? 'for_others' : 'all');
    }
  }, [scopeFilter, selectedForWhom, forOthersSummary.openCount, forOthersSummary.totalCount]);

  useEffect(() => {
    if (!csvExported) return;
    const timer = window.setTimeout(() => setCsvExported(false), 2000);
    return () => window.clearTimeout(timer);
  }, [csvExported]);

  useEffect(() => {
    setOpenSwipe(null);
  }, [
    searchTerm,
    selectedYear,
    selectedMonth,
    selectedCategory,
    selectedPayer,
    scopeFilter,
    selectedForWhom,
    onlyZeroAmount,
  ]);

  useEffect(() => {
    if (expensePendingDelete) {
      setOpenSwipe(null);
    }
  }, [expensePendingDelete]);

  const filteredExpenses = expenses.filter((exp) => {
    const expYear = Number(exp.date.slice(0, 4));
    const expMonth = Number(exp.date.slice(5, 7));
    const matchesYear = selectedYear === 'all' || expYear === selectedYear;
    const matchesMonth = selectedMonth === 'all' || expMonth === selectedMonth;
    const matchesSearch =
      exp.title.toLowerCase().includes(searchTerm.toLowerCase()) ||
      (exp.notes && exp.notes.toLowerCase().includes(searchTerm.toLowerCase())) ||
      (exp.forWhom && exp.forWhom.toLowerCase().includes(searchTerm.toLowerCase()));
    const matchesCategory =
      selectedCategory === 'all' || exp.category === selectedCategory;
    const matchesPayer =
      selectedPayer === 'all' || exp.payer === selectedPayer;
    const matchesZeroAmount = !onlyZeroAmount || exp.amount <= 0;
    const isForOthers = isForOthersExpense(exp);
    const reimbStatus = isForOthers ? getReimbursementStatus(exp) : null;
    const matchesScope =
      scopeFilter === 'all' ||
      (scopeFilter === 'couple' && !isForOthers) ||
      (scopeFilter === 'for_others' && isForOthers) ||
      (scopeFilter === 'pending_reimbursement' &&
        isForOthers &&
        reimbStatus !== 'reimbursed');
    const matchesForWhom =
      selectedForWhom === 'all' ||
      (isForOthers && normalizeForWhomKey(exp.forWhom) === selectedForWhom);
    return (
      matchesYear &&
      matchesMonth &&
      matchesSearch &&
      matchesCategory &&
      matchesPayer &&
      matchesZeroAmount &&
      matchesScope &&
      matchesForWhom
    );
  });

  const coupleFilteredTotal = filteredExpenses.reduce(
    (sum, e) => (isForOthersExpense(e) ? sum : sum + e.amount),
    0
  );
  const forOthersFilteredTotal = filteredExpenses.reduce(
    (sum, e) => (isForOthersExpense(e) ? sum + e.amount : sum),
    0
  );
  const forOthersRemainingFiltered = filteredExpenses.reduce(
    (sum, e) =>
      isForOthersExpense(e) ? sum + getRemainingReimbursement(e) : sum,
    0
  );
  const selectedForWhomLabel =
    selectedForWhom === 'all'
      ? ''
      : forOthersSummary.byPerson.find((p) => p.key === selectedForWhom)?.name ??
        (selectedForWhom || 'Senza destinatario');

  const handleExportCsv = () => {
    if (filteredExpenses.length === 0) return;

    const header = [
      'Data',
      'Esercente',
      'Categoria',
      'Pagato da',
      'Ripartizione',
      'Per chi',
      'Stato rimborso',
      'Importo',
      'Valuta',
      'Origine',
      'Note',
    ];

    const rows = filteredExpenses.map((exp) => {
      const reimbStatus = getReimbursementStatus(exp);
      const reimbLabel =
        reimbStatus === 'reimbursed'
          ? 'Restituito'
          : reimbStatus === 'partial'
            ? `Parziale (restano ${getRemainingReimbursement(exp).toFixed(2)})`
            : reimbStatus === 'pending'
              ? 'Da incassare'
              : '';
      return [
        escapeCsvCell(exp.date),
        escapeCsvCell(exp.title),
        escapeCsvCell(exp.category),
        escapeCsvCell(exp.payer === 'user' ? profile.userName : profile.partnerName),
        escapeCsvCell(formatSplitLabel(exp)),
        escapeCsvCell(exp.forWhom || ''),
        escapeCsvCell(reimbLabel),
        escapeCsvCell(exp.amount.toFixed(2)),
        escapeCsvCell(exp.currency || profile.currency),
        escapeCsvCell(exp.source),
        escapeCsvCell(exp.notes || ''),
      ];
    });

    const csvContent = `\uFEFF${[header.map(escapeCsvCell).join(','), ...rows.map((r) => r.join(','))].join('\r\n')}`;
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `duospend-spese-${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    triggerLightHaptic(10);
    setCsvExported(true);
  };

  return (
    <div className="space-y-6">
      {/* Intestazione e Controlli */}
      <div className="ds-card p-4 sm:p-6 space-y-4">
        <div className="flex items-start sm:items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-xl font-bold text-stone-900 font-display">
              Registro Spese di Coppia
            </h2>
            <p className="text-xs text-stone-500 mt-0.5">
              Visualizzazione di {filteredExpenses.length} su {expenses.length} spese totali (
              {scopeFilter === 'for_others' || scopeFilter === 'pending_reimbursement' ? (
                <>
                  Anticipato:{' '}
                  <span className="font-mono font-bold text-stone-900">
                    {formatCurrency(forOthersFilteredTotal, profile.currency)}
                  </span>
                  {' · Da incassare: '}
                  <span className="font-mono font-bold text-amber-700">
                    {formatCurrency(forOthersRemainingFiltered, profile.currency)}
                  </span>
                </>
              ) : forOthersFilteredTotal > 0 ? (
                <>
                  Totale coppia:{' '}
                  <span className="font-mono font-bold text-stone-900">
                    {formatCurrency(coupleFilteredTotal, profile.currency)}
                  </span>{' '}
                  <span className="text-stone-400">
                    (escl. {formatCurrency(forOthersFilteredTotal, profile.currency)} per altri)
                  </span>
                </>
              ) : (
                <>
                  Totale:{' '}
                  <span className="font-mono font-bold text-stone-900">
                    {formatCurrency(coupleFilteredTotal, profile.currency)}
                  </span>
                </>
              )}
              )
            </p>
            <p className="text-[11px] text-stone-400 mt-1">
              <span className="sm:hidden">
                Scorri a destra per modificare, a sinistra per eliminare, oppure tocca ⋮
              </span>
              <span className="hidden sm:inline">
                Trascina una riga o fai doppio clic per modificare
              </span>
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={filteredExpenses.length === 0}
              className={`ds-btn-secondary min-h-10 px-3 py-2 text-xs shrink-0 disabled:opacity-50 ${
                csvExported ? 'border-emerald-500/40 text-emerald-700' : ''
              }`}
              title="Esporta spese filtrate in CSV"
              aria-label="Esporta CSV"
            >
              {csvExported ? (
                <Check className="w-3.5 h-3.5 text-emerald-600" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              <span className="sm:hidden">{csvExported ? 'Fatto' : 'CSV'}</span>
              <span className="hidden sm:inline">{csvExported ? 'Esportato' : 'Esporta CSV'}</span>
            </button>
          </div>
        </div>

        {/* Barre di filtro */}
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-2.5 sm:gap-3 pt-1">
          <div className="relative col-span-2 lg:col-span-1">
            <Search className="w-4 h-4 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              inputMode="search"
              enterKeyHint="search"
              aria-label="Cerca spese per negozio, articolo o nota"
              placeholder="Cerca per negozio, articolo o nota..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className={`ds-input w-full min-h-10 pl-9 ${searchTerm ? 'pr-9' : 'pr-3'} py-2 text-xs`}
            />
            {searchTerm && (
              <button
                type="button"
                onClick={() => setSearchTerm('')}
                aria-label="Cancella ricerca"
                className="absolute right-1 top-1/2 -translate-y-1/2 h-8 w-8 rounded-lg text-stone-400 hover:text-stone-700 hover:bg-stone-100 inline-flex items-center justify-center cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <select
            value={selectedYear === 'all' ? 'all' : String(selectedYear)}
            onChange={(e) => {
              const val = e.target.value;
              setSelectedYear(val === 'all' ? 'all' : Number(val));
              if (val === 'all') setSelectedMonth('all');
            }}
            aria-label="Filtra per anno"
            className="ds-input w-full min-h-10 px-3 py-2 text-xs"
          >
            <option value="all">Tutti gli anni</option>
            {availableYears.map((y) => (
              <option key={y} value={y}>
                Anno {y}
              </option>
            ))}
          </select>

          <select
            value={selectedMonth === 'all' ? 'all' : String(selectedMonth)}
            onChange={(e) => {
              const val = e.target.value;
              setSelectedMonth(val === 'all' ? 'all' : Number(val));
            }}
            aria-label="Filtra per mese"
            className="ds-input w-full min-h-10 px-3 py-2 text-xs"
          >
            <option value="all">Tutti i mesi</option>
            {EXPENSE_MONTH_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          <select
            value={selectedCategory}
            onChange={(e) => setSelectedCategory(e.target.value)}
            aria-label="Filtra per categoria"
            className="ds-input w-full min-h-10 px-3 py-2 text-xs"
          >
            <option value="all">Tutte le Categorie</option>
            {filterCategories.map((cat) => (
              <option key={cat} value={cat}>
                {cat}
              </option>
            ))}
          </select>

          <select
            value={selectedPayer}
            onChange={(e) => setSelectedPayer(e.target.value)}
            aria-label="Filtra per pagatore"
            className="ds-input w-full min-h-10 px-3 py-2 text-xs"
          >
            <option value="all">Tutti i Pagatori</option>
            <option value="user">Pagato da {profile.userName}</option>
            <option value="partner">Pagato da {profile.partnerName}</option>
          </select>
        </div>

        {forOthersSummary.totalCount > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            {(
              [
                { id: 'all', label: 'Tutte' },
                { id: 'couple', label: 'Solo coppia' },
                { id: 'for_others', label: `Per altri (${forOthersSummary.totalCount})` },
                ...(forOthersSummary.openCount > 0
                  ? [
                      {
                        id: 'pending_reimbursement' as const,
                        label: `Da incassare (${forOthersSummary.openCount})`,
                      },
                    ]
                  : []),
              ] as Array<{ id: ExpenseListScopeFilter; label: string }>
            ).map((opt) => {
              const active = scopeFilter === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setScopeFilter(opt.id);
                    if (opt.id === 'all' || opt.id === 'couple') {
                      setSelectedForWhom('all');
                    } else if (opt.id === 'pending_reimbursement' || opt.id === 'for_others') {
                      setSelectedYear('all');
                      setSelectedMonth('all');
                    }
                  }}
                  className={`min-h-8 px-2.5 py-1 rounded-lg border text-xs font-semibold transition-colors cursor-pointer ${
                    active
                      ? 'border-orange-500 bg-orange-500/12 text-orange-800'
                      : 'border-stone-200 bg-white text-stone-600 hover:bg-stone-50'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}

            {selectedForWhom !== 'all' && (
              <button
                type="button"
                onClick={() => setSelectedForWhom('all')}
                className="min-h-8 px-2.5 py-1 rounded-lg border border-amber-500/35 bg-amber-500/12 text-amber-900 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                title="Rimuovi filtro persona"
              >
                <span>Per: {selectedForWhomLabel}</span>
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
        )}

        {forOthersSummary.openCount > 0 && (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/8 px-3 py-2.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <Users className="w-4 h-4 text-amber-700 shrink-0" />
                <span className="font-semibold text-stone-800">
                  In attesa da terzi:{' '}
                  <span className="font-mono font-bold text-amber-800">
                    {formatCurrency(forOthersSummary.totalRemaining, profile.currency)}
                  </span>{' '}
                  <span className="text-stone-500 font-normal">
                    ({forOthersSummary.openCount}{' '}
                    {forOthersSummary.openCount === 1 ? 'spesa' : 'spese'} · escluse da budget e saldo)
                  </span>
                </span>
              </div>

              <button
                type="button"
                onClick={() => {
                  if (scopeFilter === 'pending_reimbursement' && selectedForWhom === 'all') {
                    setScopeFilter('all');
                  } else {
                    setScopeFilter('pending_reimbursement');
                    setSelectedForWhom('all');
                    setSelectedYear('all');
                    setSelectedMonth('all');
                  }
                }}
                className="text-xs font-semibold text-orange-700 hover:underline cursor-pointer shrink-0"
              >
                {scopeFilter === 'pending_reimbursement' && selectedForWhom === 'all'
                  ? 'Mostra tutte'
                  : 'Vedi da incassare'}
              </button>
            </div>

            {forOthersSummary.byPerson.some((p) => p.remaining > 0) && (
              <div className="flex flex-wrap gap-1.5">
                {forOthersSummary.byPerson
                  .filter((p) => p.remaining > 0)
                  .map((person) => {
                    const isSelected =
                      selectedForWhom === person.key &&
                      (scopeFilter === 'for_others' || scopeFilter === 'pending_reimbursement');
                    return (
                      <button
                        key={person.key || '__empty__'}
                        type="button"
                        onClick={() => {
                          if (isSelected) {
                            setSelectedForWhom('all');
                            setScopeFilter('all');
                          } else {
                            setScopeFilter('pending_reimbursement');
                            setSelectedForWhom(person.key);
                            setSelectedYear('all');
                            setSelectedMonth('all');
                          }
                        }}
                        className={`min-h-7 px-2 py-0.5 rounded-lg border text-[11px] font-semibold transition-colors cursor-pointer ${
                          isSelected
                            ? 'border-amber-600 bg-amber-600 text-white'
                            : 'border-amber-500/30 bg-white/80 text-stone-700 hover:bg-amber-50'
                        }`}
                      >
                        {person.name} ·{' '}
                        <span className="font-mono">
                          {formatCurrency(person.remaining, profile.currency)}
                        </span>
                      </button>
                    );
                  })}
              </div>
            )}
          </div>
        )}

        {filteredExpenses.length === 0 && expenses.length > 0 && selectedYear !== 'all' && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-stone-200/80 bg-stone-50/70 px-3 py-2 text-xs text-stone-700">
            <span>
              Nessuna spesa visibile per l&apos;anno <strong>{selectedYear}</strong> con i filtri attuali.
            </span>
            <button
              type="button"
              onClick={() => {
                setSelectedYear('all');
                setSelectedMonth('all');
              }}
              className="font-semibold text-orange-600 hover:underline cursor-pointer"
            >
              Mostra tutti gli anni
            </button>
          </div>
        )}

        {onlyZeroAmount && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            <span className="inline-flex items-center gap-1.5 font-semibold">
              <AlertTriangle className="h-3.5 w-3.5 text-amber-600 shrink-0" />
              Filtro attivo: solo spese con importo 0 €
            </span>
            {onClearZeroAmountFilter && (
              <button
                type="button"
                onClick={onClearZeroAmountFilter}
                className="font-semibold underline hover:no-underline cursor-pointer"
              >
                Mostra tutte
              </button>
            )}
          </div>
        )}
      </div>

      {/* Elenco Spese */}
      <div className="ds-card overflow-hidden">
        {filteredExpenses.length === 0 ? (
          <div className="p-12 text-center space-y-3">
            <div className="w-12 h-12 rounded-2xl bg-stone-100 text-stone-400 flex items-center justify-center mx-auto">
              <Receipt className="w-6 h-6" />
            </div>
            <p className="text-sm font-semibold text-stone-800">Nessuna spesa trovata</p>
            <p className="text-xs text-stone-500 max-w-sm mx-auto">
              Modifica i filtri di ricerca, oppure scatta una foto a uno scontrino per aggiungere la prima spesa.
            </p>
            <button
              type="button"
              onClick={onOpenScanReceipt}
              className="ds-btn-primary mt-2 px-4 py-2 text-xs"
            >
              <Camera className="w-3.5 h-3.5" />
              <span>Scansiona Scontrino con Fotocamera</span>
            </button>
          </div>
        ) : (
          <div className="ds-stagger divide-y divide-stone-100">
            {filteredExpenses.map((exp) => {
              const isExpanded = expandedId === exp.id;
              const hasDetails = Boolean((exp.items && exp.items.length > 0) || exp.receiptUrl);
              const payerName = exp.payer === 'user' ? profile.userName : profile.partnerName;
              const isForOthers = isForOthersExpense(exp);
              const reimbStatus = isForOthers ? getReimbursementStatus(exp) : null;
              const duplicateCandidate =
                exp.reconciliationStatus === 'possible_duplicate' && exp.duplicateCandidateId
                  ? expenseById.get(exp.duplicateCandidateId)
                  : undefined;
              const mobileMenuItems: RowActionMenuItem[] = [
                ...(isForOthers && onToggleReimbursed
                  ? [
                      {
                        id: 'toggle-reimbursed',
                        label:
                          reimbStatus === 'reimbursed'
                            ? 'Segna come da incassare'
                            : 'Segna come restituita (100%)',
                        icon:
                          reimbStatus === 'reimbursed' ? (
                            <RotateCcw className="w-4 h-4 text-stone-600" />
                          ) : (
                            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                          ),
                        onSelect: () => onToggleReimbursed(exp),
                      },
                    ]
                  : []),
                ...(hasDetails
                  ? [
                      {
                        id: 'details',
                        label: isExpanded ? 'Nascondi dettagli' : 'Vedi dettagli scontrino',
                        icon: <ChevronDown className={`w-4 h-4 ${isExpanded ? 'rotate-180' : ''}`} />,
                        onSelect: () => setExpandedId(isExpanded ? null : exp.id),
                      },
                    ]
                  : []),
                ...(exp.reconciliationStatus === 'possible_duplicate' &&
                duplicateCandidate &&
                onMergeDuplicateExpense
                  ? [
                      {
                        id: 'merge-duplicate',
                        label: `Unisci con “${duplicateCandidate.title}”`,
                        icon: <GitMerge className="w-4 h-4 text-amber-600" />,
                        onSelect: () => onMergeDuplicateExpense(exp.id, duplicateCandidate.id),
                      },
                    ]
                  : []),
                ...(exp.reconciliationStatus === 'possible_duplicate' && onDismissDuplicateExpense
                  ? [
                      {
                        id: 'dismiss-duplicate',
                        label: duplicateCandidate
                          ? 'Mantieni separate (non è doppia)'
                          : 'Conferma spesa',
                        icon: <Check className="w-4 h-4 text-emerald-600" />,
                        onSelect: () => onDismissDuplicateExpense(exp.id),
                      },
                    ]
                  : []),
                {
                  id: 'edit',
                  label: 'Modifica spesa',
                  icon: <Edit3 className="w-4 h-4 text-orange-600" />,
                  onSelect: () => onEditExpense(exp),
                },
                {
                  id: 'delete',
                  label: 'Elimina spesa',
                  icon: <Trash2 className="w-4 h-4" />,
                  tone: 'danger',
                  onSelect: () => setExpensePendingDelete(exp),
                },
              ];

              const hasSecondaryBadges =
                isForOthers ||
                exp.source !== 'manual' ||
                Boolean(exp.linkedSources && exp.linkedSources.length > 1) ||
                Boolean(exp.recurringRuleId) ||
                Boolean(exp.tripId && tripNameById.get(exp.tripId)) ||
                exp.amount <= 0 ||
                exp.reconciliationStatus === 'zero_quarantine' ||
                exp.reconciliationStatus === 'possible_duplicate';
              const hasAnyTags = hasSecondaryBadges || hasDetails;

              return (
                <SwipeableActionRow
                  key={exp.id}
                  disabled={isExpanded || openMenuId === exp.id}
                  openSide={openSwipe?.id === exp.id ? openSwipe.side : null}
                  onOpenSideChange={(side) => {
                    setOpenSwipe((current) => {
                      if (side) return { id: exp.id, side };
                      return current?.id === exp.id ? null : current;
                    });
                  }}
                  leftAction={{
                    label: 'Modifica',
                    armedLabel: 'Modifica',
                    icon: <Edit3 className="w-5 h-5" />,
                    tone: 'primary',
                    onTrigger: () => onEditExpense(exp),
                  }}
                  rightAction={{
                    label: 'Elimina',
                    armedLabel: 'Elimina',
                    icon: <Trash2 className="w-5 h-5" />,
                    tone: 'danger',
                    onTrigger: () => setExpensePendingDelete(exp),
                  }}
                  contentClassName={`px-3.5 py-3 sm:px-4 sm:py-3.5 hover:bg-stone-50/50 transition-colors ${
                    exp.amount <= 0 ? 'border-l-4 border-amber-400 bg-amber-50/40' : ''
                  }`}
                >
                  <div
                    onDoubleClick={(e) => {
                      const target = e.target as HTMLElement;
                      if (!target.closest('button') && !target.closest('[data-no-swipe="true"]')) {
                        onEditExpense(exp);
                      }
                    }}
                    title="Trascina o fai doppio clic per modificare questa spesa"
                  >
                    <div
                      className="flex items-start gap-3 cursor-pointer sm:cursor-auto"
                      onClick={(e) => {
                        const target = e.target as HTMLElement;
                        if (
                          window.innerWidth < 640 &&
                          !target.closest('button') &&
                          !target.closest('[data-no-swipe="true"]')
                        ) {
                          onEditExpense(exp);
                        }
                      }}
                    >
                      <CategoryBadge category={exp.category} size="lg" className="mt-0.5" />

                      <div className="min-w-0 flex-1">
                        {/* Riga 1: Titolo a tutta larghezza libera + Importo + Azioni */}
                        <div className="flex items-center justify-between gap-2">
                          <h4 className="min-w-0 flex-1 truncate text-[14px] sm:text-[15px] font-bold leading-snug text-stone-900">
                            {exp.title}
                          </h4>

                          <div className="flex items-center gap-0.5 sm:gap-1.5 shrink-0">
                            <span
                              className={`text-[14px] sm:text-base font-bold font-mono tabular-nums ${
                                reimbStatus === 'reimbursed' ? 'text-stone-500' : 'text-stone-900'
                              }`}
                            >
                              {formatCurrency(exp.amount, exp.currency)}
                            </span>

                            <div className="sm:hidden shrink-0">
                              <RowActionMenu
                                label={`Azioni per ${exp.title}`}
                                items={mobileMenuItems}
                                onOpenChange={(open) => setOpenMenuId(open ? exp.id : null)}
                                triggerClassName="-mr-2 -my-1.5"
                              />
                            </div>

                            <div className="hidden sm:flex items-center justify-end gap-1">
                              {isForOthers && onToggleReimbursed && (
                                <button
                                  type="button"
                                  onClick={() => onToggleReimbursed(exp)}
                                  className={`min-h-10 min-w-10 p-2 rounded-xl transition-colors flex items-center justify-center cursor-pointer ${
                                    reimbStatus === 'reimbursed'
                                      ? 'text-stone-500 hover:text-stone-900 hover:bg-stone-100'
                                      : 'text-emerald-600 hover:text-emerald-700 hover:bg-emerald-50'
                                  }`}
                                  title={
                                    reimbStatus === 'reimbursed'
                                      ? 'Segna come da incassare'
                                      : 'Segna come restituita (100%)'
                                  }
                                  aria-label={
                                    reimbStatus === 'reimbursed'
                                      ? `Segna ${exp.title} come da incassare`
                                      : `Segna ${exp.title} come restituita`
                                  }
                                >
                                  {reimbStatus === 'reimbursed' ? (
                                    <RotateCcw className="w-3.5 h-3.5" />
                                  ) : (
                                    <CheckCircle2 className="w-3.5 h-3.5" />
                                  )}
                                </button>
                              )}
                              {hasDetails && (
                                <button
                                  type="button"
                                  onClick={() => setExpandedId(isExpanded ? null : exp.id)}
                                  className="min-h-10 min-w-10 p-2 rounded-xl text-stone-500 hover:text-stone-700 hover:bg-stone-100 transition-colors flex items-center justify-center cursor-pointer"
                                  title="Vedi dettaglio articoli"
                                  aria-label={`Vedi dettagli di ${exp.title}`}
                                >
                                  <ChevronDown
                                    className={`w-3.5 h-3.5 transition-transform ${
                                      isExpanded ? 'rotate-180' : ''
                                    }`}
                                  />
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => onEditExpense(exp)}
                                className="min-h-10 min-w-10 px-2 py-2 rounded-xl text-stone-500 hover:text-stone-900 hover:bg-stone-100 transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
                                title="Modifica spesa"
                                aria-label={`Modifica ${exp.title}`}
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setExpensePendingDelete(exp)}
                                className="min-h-10 min-w-10 p-2 rounded-xl text-stone-500 hover:text-rose-600 hover:bg-rose-50 transition-colors flex items-center justify-center cursor-pointer"
                                title="Elimina spesa"
                                aria-label={`Elimina ${exp.title}`}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        </div>

                        {/* Riga 2: Metadati compatti su smartphone, completi su desktop */}
                        <div className="mt-0.5 flex items-center justify-between gap-2 text-xs text-stone-500 sm:hidden">
                          <div className="min-w-0 truncate">
                            <time dateTime={exp.date}>{formatShortExpenseDate(exp.date)}</time>
                            {' · '}
                            <span className="font-medium text-stone-700">{payerName}</span>
                            {' · '}
                            <span>{exp.category}</span>
                          </div>
                          <span className="shrink-0 font-mono text-[11px] font-medium text-stone-500">
                            {formatCompactSplitLabel(exp)}
                          </span>
                        </div>

                        <div className="mt-1 hidden sm:flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-stone-500">
                          <time dateTime={exp.date} className="font-mono text-[11px]">
                            {exp.date}
                          </time>
                          <span aria-hidden="true">·</span>
                          <span>{exp.category}</span>
                          <span aria-hidden="true">·</span>
                          <span>
                            Pagato da <strong className="text-stone-700">{payerName}</strong>
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{formatSplitLabel(exp)}</span>
                        </div>

                        {/* Riga 3: Badge origine / stato / dettagli scontrino */}
                        {hasAnyTags && (
                          <div className={hasSecondaryBadges ? 'mt-1.5' : 'mt-1.5 sm:hidden'}>
                            <div className="flex flex-wrap items-center gap-1.5">
                              {isForOthers && <ReimbursementBadge expense={exp} />}
                              {isForOthers && (
                                <span className="hidden sm:inline-flex shrink-0 items-center rounded-md border border-stone-200 bg-stone-100/80 px-1.5 py-0.5 text-[10px] font-medium text-stone-600">
                                  Esclusa da report
                                </span>
                              )}
                              {exp.source !== 'manual' && (
                                <SourceBadge source={exp.source} compact />
                              )}
                              {exp.linkedSources && exp.linkedSources.length > 1 && (
                                <span
                                  title={`Riconciliata su ${exp.linkedSources.length} canali`}
                                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-emerald-500/25 bg-emerald-500/12 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700"
                                >
                                  <GitMerge className="h-3 w-3" />
                                  {exp.linkedSources.length} fonti
                                </span>
                              )}
                              {exp.recurringRuleId && (
                                <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-indigo-500/25 bg-indigo-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700">
                                  <RefreshCw className="h-2.5 w-2.5" />
                                  Fissa
                                </span>
                              )}
                              {exp.tripId && tripNameById.get(exp.tripId) && (
                                <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-orange-500/25 bg-orange-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-orange-700">
                                  <Plane className="h-2.5 w-2.5" />
                                  {tripNameById.get(exp.tripId)}
                                </span>
                              )}
                              {(exp.amount <= 0 || exp.reconciliationStatus === 'zero_quarantine') && (
                                <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-amber-500/25 bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">
                                  <AlertTriangle className="h-3 w-3" />
                                  Quarantena 0 €
                                </span>
                              )}
                              {exp.reconciliationStatus === 'possible_duplicate' && (
                                <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-amber-500/30 bg-amber-500/12 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                                  <AlertTriangle className="h-3 w-3" />
                                  Possibile doppione
                                </span>
                              )}
                              {hasDetails && (
                                <button
                                  type="button"
                                  data-no-swipe="true"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setExpandedId(isExpanded ? null : exp.id);
                                  }}
                                  className="sm:hidden inline-flex items-center gap-1 rounded-md border border-orange-500/25 bg-orange-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-orange-700 cursor-pointer"
                                >
                                  <ChevronDown
                                    className={`h-3 w-3 transition-transform ${
                                      isExpanded ? 'rotate-180' : ''
                                    }`}
                                    aria-hidden="true"
                                  />
                                  <span>{isExpanded ? 'Nascondi scontrino' : 'Scontrino'}</span>
                                </button>
                              )}
                            </div>
                          </div>
                        )}

                        {exp.notes && (
                          <p className="mt-1 break-words text-[11px] sm:text-xs text-stone-500 line-clamp-1 sm:line-clamp-2">
                            {exp.notes}
                          </p>
                        )}

                        {exp.reconciliationStatus === 'possible_duplicate' &&
                          (onMergeDuplicateExpense || onDismissDuplicateExpense) && (
                            <div
                              data-no-swipe="true"
                              onClick={(e) => e.stopPropagation()}
                              className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-2.5 py-2 text-[11px] text-amber-900"
                            >
                              <span className="min-w-0 flex-1">
                                {duplicateCandidate
                                  ? `Simile a “${duplicateCandidate.title}” (${duplicateCandidate.date}). È lo stesso pagamento?`
                                  : 'Possibile movimento duplicato da notifica.'}
                              </span>
                              <div className="flex items-center gap-1.5 shrink-0">
                                {duplicateCandidate && onMergeDuplicateExpense && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onMergeDuplicateExpense(exp.id, duplicateCandidate.id);
                                    }}
                                    className="inline-flex min-h-8 items-center gap-1 rounded-lg bg-amber-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-amber-700 transition-colors cursor-pointer"
                                  >
                                    <GitMerge className="h-3 w-3" />
                                    Unisci
                                  </button>
                                )}
                                {onDismissDuplicateExpense && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onDismissDuplicateExpense(exp.id);
                                    }}
                                    className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-amber-500/35 bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-500/25 transition-colors cursor-pointer"
                                  >
                                    <Check className="h-3 w-3" />
                                    {duplicateCandidate ? 'Mantieni separate' : 'Conferma'}
                                  </button>
                                )}
                              </div>
                            </div>
                          )}
                      </div>
                    </div>

                    {isExpanded && (
                      <div className="ds-expand-in mt-3 pt-3 border-t border-stone-100 bg-stone-50/50 -mx-3.5 sm:-mx-4 -mb-3 sm:-mb-3.5 p-4 rounded-b-xl space-y-3">
                      {exp.items && exp.items.length > 0 && (
                        <div>
                          <span className="text-[11px] font-semibold text-stone-600 uppercase tracking-wide block mb-1">
                            Articoli Rilevati nello Scontrino
                          </span>
                          <div className="space-y-1">
                            {exp.items.map((it, idx) => (
                              <div
                                key={idx}
                                className="flex justify-between text-xs text-stone-700 py-0.5 border-b border-stone-100 last:border-0"
                              >
                                <span>{it.name}</span>
                                <span className="font-mono tabular-nums">
                                  {formatCurrency(it.price, exp.currency)}
                                </span>
                              </div>
                            ))}
                            {exp.tax && exp.tax > 0 && (
                              <div className="flex justify-between text-xs text-stone-500 pt-1">
                                <span>IVA (Imposta)</span>
                                <span className="font-mono tabular-nums">
                                  {formatCurrency(exp.tax, exp.currency)}
                                </span>
                              </div>
                            )}
                          </div>
                        </div>
                      )}

                      {exp.receiptUrl && (
                        <div>
                          <span className="text-[11px] font-semibold text-stone-600 uppercase tracking-wide block mb-1">
                            Foto Scontrino Allegata
                          </span>
                          <div className="w-36 h-36 rounded-xl overflow-hidden border border-stone-200 bg-stone-900">
                            <img
                              src={exp.receiptUrl}
                              alt="Scontrino allegato"
                              className="w-full h-full object-cover"
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                  </div>
                </SwipeableActionRow>
              );
            })}
          </div>
        )}
      </div>

      <ConfirmDialog
        isOpen={Boolean(expensePendingDelete)}
        variant="danger"
        title="Eliminare questa spesa?"
        description={
          expensePendingDelete
            ? `“${expensePendingDelete.title}” (${formatCurrency(
                expensePendingDelete.amount,
                expensePendingDelete.currency
              )} · ${expensePendingDelete.date} · pagata da ${
                expensePendingDelete.payer === 'user' ? profile.userName : profile.partnerName
              }) verrà rimossa dal registro. Potrai ripristinarla subito dall’avviso in basso.`
            : ''
        }
        confirmLabel="Elimina"
        cancelLabel="Annulla"
        onConfirm={() => {
          if (expensePendingDelete) {
            onDeleteExpense(expensePendingDelete.id);
          }
          setExpensePendingDelete(null);
        }}
        onCancel={() => setExpensePendingDelete(null)}
      />
    </div>
  );
};
