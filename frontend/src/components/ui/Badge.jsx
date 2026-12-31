import React from 'react';

const badgeVariants = {
  default: 'bg-slate-100 text-slate-700 border-slate-200',
  neutral: 'bg-slate-100 text-slate-600 border-slate-200',
  bullish: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  success: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  bearish: 'bg-rose-50 text-rose-700 border-rose-200',
  danger: 'bg-rose-50 text-rose-700 border-rose-200',
  warning: 'bg-amber-50 text-amber-700 border-amber-200',
  info: 'bg-blue-50 text-blue-700 border-blue-200',
  cyan: 'bg-cyan-50 text-cyan-700 border-cyan-200',
  purple: 'bg-purple-50 text-purple-700 border-purple-200',
};

const dotColors = {
  default: 'bg-slate-500',
  neutral: 'bg-slate-400',
  bullish: 'bg-emerald-600',
  success: 'bg-emerald-600',
  bearish: 'bg-rose-600',
  danger: 'bg-rose-600',
  warning: 'bg-amber-600',
  info: 'bg-blue-600',
  cyan: 'bg-cyan-600',
  purple: 'bg-purple-600',
};

const badgeSizes = {
  xs: 'text-[10px] px-1.5 py-0.5 gap-1',
  sm: 'text-xs px-2 py-0.5 gap-1.5',
  md: 'text-xs px-2.5 py-1 gap-1.5',
};

export function Badge({
  children,
  variant = 'default',
  size = 'xs',
  dot = false,
  mono = true,
  className = '',
  ...props
}) {
  const variantClass = badgeVariants[variant] || badgeVariants.default;
  const dotClass = dotColors[variant] || dotColors.default;
  const sizeClass = badgeSizes[size] || badgeSizes.xs;
  const fontClass = mono ? 'font-mono' : 'font-sans';

  return (
    <span
      className={`inline-flex items-center font-medium border rounded select-none ${variantClass} ${sizeClass} ${fontClass} ${className}`}
      {...props}
    >
      {dot && <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotClass}`} />}
      {children}
    </span>
  );
}

export default Badge;
