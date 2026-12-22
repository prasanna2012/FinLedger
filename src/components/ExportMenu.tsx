import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, Download, Loader2 } from 'lucide-react';

export interface ExportMenuOption {
  id: string;
  label: string;
  description?: string;
  icon: React.ComponentType<{ className?: string }>;
  iconClassName?: string;
  onSelect: () => void | Promise<void>;
}

interface ExportMenuProps {
  label?: string;
  options: ExportMenuOption[];
  variant?: 'outline' | 'dark';
  align?: 'left' | 'right';
}

export const ExportMenu: React.FC<ExportMenuProps> = ({
  label = 'Export',
  options,
  variant = 'outline',
  align = 'right',
}) => {
  const [open, setOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const handleSelect = async (opt: ExportMenuOption) => {
    setBusyId(opt.id);
    try {
      await opt.onSelect();
      setOpen(false);
    } finally {
      setBusyId(null);
    }
  };

  const buttonClasses =
    variant === 'dark'
      ? 'inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer whitespace-nowrap'
      : 'inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 cursor-pointer whitespace-nowrap';

  return (
    <div ref={containerRef} className="relative inline-block">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className={buttonClasses}
      >
        {busyId ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
        ) : (
          <Download className="h-3.5 w-3.5" />
        )}
        <span>{label}</span>
        <ChevronDown className={`h-3.5 w-3.5 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div
          role="menu"
          className={`absolute z-40 mt-1.5 w-56 rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg ${
            align === 'right' ? 'right-0' : 'left-0'
          }`}
        >
          {options.map((opt) => {
            const Icon = opt.icon;
            const isBusy = busyId === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="menuitem"
                disabled={busyId !== null}
                onClick={() => void handleSelect(opt)}
                className="flex w-full items-start gap-2.5 rounded-lg px-3 py-2 text-left transition-colors hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
              >
                {isBusy ? (
                  <Loader2 className="mt-0.5 h-4 w-4 animate-spin text-slate-500 shrink-0" />
                ) : (
                  <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${opt.iconClassName || 'text-slate-600'}`} />
                )}
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-slate-900">{opt.label}</p>
                  {opt.description && (
                    <p className="text-[11px] text-slate-500 leading-tight">{opt.description}</p>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
