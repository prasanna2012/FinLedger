import React from 'react';
import { Check, X } from 'lucide-react';
import { evaluatePasswordStrength } from '../lib/driveCrypto.ts';

interface PasswordStrengthMeterProps {
  password: string;
}

export const PasswordStrengthMeter: React.FC<PasswordStrengthMeterProps> = ({ password }) => {
  const result = evaluatePasswordStrength(password);

  const barColor = result.isStrong
    ? 'bg-emerald-600'
    : result.score >= 4
      ? 'bg-lime-500'
      : result.score >= 3
        ? 'bg-amber-500'
        : result.score > 0
          ? 'bg-red-500'
          : 'bg-slate-200';

  const labelColor = result.isStrong
    ? 'text-emerald-700'
    : result.score >= 4
      ? 'text-lime-700'
      : result.score >= 3
        ? 'text-amber-700'
        : result.score > 0
          ? 'text-red-600'
          : 'text-slate-500';

  return (
    <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
      <div className="flex items-center justify-between text-[11px]">
        <span className="font-semibold text-slate-600">Password strength</span>
        <span className={`font-semibold ${labelColor}`}>
          {result.label === 'Empty' ? 'Required' : result.label}
        </span>
      </div>

      <div className="grid grid-cols-5 gap-1">
        {[1, 2, 3, 4, 5].map((level) => (
          <div
            key={level}
            className={`h-1.5 rounded-full transition-colors ${
              password.length > 0 && result.score >= level ? barColor : 'bg-slate-200'
            }`}
          />
        ))}
      </div>

      <ul className="grid grid-cols-1 gap-1 pt-0.5 sm:grid-cols-2">
        {result.checks.map((check) => (
          <li
            key={check.id}
            className={`flex items-center gap-1.5 text-[11px] ${
              check.passed ? 'text-emerald-700 font-medium' : 'text-slate-500'
            }`}
          >
            {check.passed ? (
              <Check className="h-3 w-3 shrink-0 text-emerald-600" />
            ) : (
              <X className="h-3 w-3 shrink-0 text-slate-400" />
            )}
            <span>{check.label}</span>
          </li>
        ))}
      </ul>

      {password.length > 0 && !result.isStrong && result.score <= 2 && result.error?.includes('common') && (
        <p className="text-[11px] font-medium text-red-600">{result.error}</p>
      )}
    </div>
  );
};
