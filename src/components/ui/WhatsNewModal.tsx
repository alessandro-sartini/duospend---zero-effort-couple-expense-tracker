import React from 'react';
import { BellRing, Check, ChevronDown, ShieldCheck, Sparkles } from 'lucide-react';
import {
  CURRENT_RELEASE_NOTE,
  RELEASE_NOTES,
  type ReleaseNoteEntry,
  type ReleaseNoteSection,
} from '../../constants/releaseNotes';
import { ModalShell } from './ModalShell';

interface WhatsNewModalProps {
  isOpen: boolean;
  onClose: () => void;
  release?: ReleaseNoteEntry;
}

const SECTION_STYLE: Record<
  ReleaseNoteSection['id'],
  {
    icon: typeof Sparkles;
    badgeClass: string;
    dotClass: string;
  }
> = {
  features: {
    icon: Sparkles,
    badgeClass: 'bg-orange-500/12 text-orange-600 border-orange-500/25',
    dotClass: 'bg-orange-500',
  },
  notifications: {
    icon: BellRing,
    badgeClass: 'bg-emerald-500/12 text-emerald-600 border-emerald-500/25',
    dotClass: 'bg-emerald-500',
  },
  security: {
    icon: ShieldCheck,
    badgeClass: 'bg-sky-500/12 text-sky-600 border-sky-500/25',
    dotClass: 'bg-sky-500',
  },
};

export const WhatsNewModal: React.FC<WhatsNewModalProps> = ({
  isOpen,
  onClose,
  release = CURRENT_RELEASE_NOTE,
}) => {
  const previousReleases = RELEASE_NOTES.filter((entry) => entry.version !== release.version);

  return (
    <ModalShell
      isOpen={isOpen}
      onClose={onClose}
      title="Novità in DuoSpend"
      subtitle="L’app è stata aggiornata"
      icon={Sparkles}
      iconClassName="bg-orange-500/12 text-orange-600 border-orange-500/25"
      maxWidth="lg"
      closeLabel="Chiudi novità dell’aggiornamento"
      mobileBottomSheet
      closeOnBackdrop
      headerExtra={
        <span className="inline-flex items-center rounded-full border border-orange-500/25 bg-orange-500/12 px-2.5 py-1 font-mono text-[11px] font-bold text-orange-600">
          v{release.version}
        </span>
      }
      footer={
        <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-2.5">
          <p className="text-[11px] text-stone-500 text-center sm:text-left">
            Questo riepilogo appare una sola volta dopo l’aggiornamento.
          </p>
          <button
            type="button"
            onClick={onClose}
            className="ds-btn-primary min-h-11 px-5 py-2.5 text-sm w-full sm:w-auto"
          >
            <Check className="w-4 h-4" />
            <span>Perfetto, inizia</span>
          </button>
        </div>
      }
    >
      <div className="p-4 sm:p-6 space-y-5">
        <div className="ds-subcard p-4 sm:p-5 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700">
              Aggiornamento installato
            </span>
            <span className="text-[11px] font-medium text-stone-500">{release.date}</span>
          </div>
          <h4 className="text-sm sm:text-base font-bold text-stone-900 leading-snug">
            {release.headline}
          </h4>
          <p className="text-xs sm:text-[13px] text-stone-600 leading-relaxed">
            {release.summary}
          </p>
        </div>

        <div className="space-y-4">
          {release.sections.map((section) => {
            const style = SECTION_STYLE[section.id];
            const SectionIcon = style.icon;
            return (
              <section key={section.id} className="space-y-2.5">
                <div className="flex items-center gap-2">
                  <span
                    className={`inline-flex h-6 w-6 items-center justify-center rounded-lg border ${style.badgeClass}`}
                    aria-hidden="true"
                  >
                    <SectionIcon className="h-3.5 w-3.5" />
                  </span>
                  <h5 className="text-xs font-bold uppercase tracking-wider text-stone-700">
                    {section.label}
                  </h5>
                </div>

                <ul className="space-y-2">
                  {section.items.map((item) => (
                    <li
                      key={item.title}
                      className="ds-subcard px-3.5 py-3 flex items-start gap-3"
                    >
                      <span
                        className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${style.dotClass}`}
                        aria-hidden="true"
                      />
                      <div className="min-w-0 space-y-0.5">
                        <p className="text-xs sm:text-[13px] font-semibold text-stone-900 leading-snug">
                          {item.title}
                        </p>
                        <p className="text-xs text-stone-600 leading-relaxed">
                          {item.description}
                        </p>
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>

        {previousReleases.length > 0 && (
          <details className="group ds-subcard px-3.5 py-2.5">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-2 py-1 text-xs font-semibold text-stone-700 select-none">
              <span>Versioni precedenti</span>
              <ChevronDown
                className="h-4 w-4 text-stone-400 transition-transform duration-200 group-open:rotate-180"
                aria-hidden="true"
              />
            </summary>
            <div className="mt-2.5 space-y-3 border-t border-stone-200/70 pt-3">
              {previousReleases.map((prev) => (
                <div key={prev.version} className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[11px] font-bold text-stone-800">
                      v{prev.version}
                    </span>
                    <span className="text-[11px] text-stone-500">{prev.date}</span>
                  </div>
                  <p className="text-xs font-semibold text-stone-800">{prev.headline}</p>
                  <p className="text-[11px] text-stone-600 leading-relaxed">{prev.summary}</p>
                </div>
              ))}
            </div>
          </details>
        )}
      </div>
    </ModalShell>
  );
};
