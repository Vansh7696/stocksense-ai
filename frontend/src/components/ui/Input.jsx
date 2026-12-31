import React from 'react';

export const Input = React.forwardRef(function Input(
  {
    label,
    error,
    helperText,
    icon: Icon,
    trailingIcon: TrailingIcon,
    onTrailingIconClick,
    mono = false,
    className = '',
    containerClassName = '',
    disabled = false,
    id,
    ...props
  },
  ref
) {
  const inputId = id || (label ? `input-${label.toLowerCase().replace(/\s+/g, '-')}` : undefined);

  return (
    <div className={`space-y-1.5 ${containerClassName}`}>
      {label && (
        <label
          htmlFor={inputId}
          className="block text-xs font-medium text-slate-700 tracking-tight"
        >
          {label}
        </label>
      )}

      <div className="relative flex items-center">
        {Icon && (
          <div className="absolute left-3 text-slate-400 pointer-events-none flex items-center justify-center">
            <Icon className="w-4 h-4" />
          </div>
        )}

        <input
          ref={ref}
          id={inputId}
          disabled={disabled}
          className={`w-full bg-white border rounded-lg text-xs text-slate-900 placeholder-slate-400 transition-all duration-150 focus:outline-none focus:ring-2 ${
            mono ? 'font-mono' : 'font-sans'
          } ${Icon ? 'pl-9' : 'pl-3.5'} ${TrailingIcon ? 'pr-9' : 'pr-3.5'} py-2 ${
            error
              ? 'border-rose-400 focus:border-rose-500 focus:ring-rose-500/20 text-rose-900'
              : 'border-slate-300 hover:border-slate-400 focus:border-blue-600 focus:ring-blue-600/15'
          } ${disabled ? 'opacity-60 cursor-not-allowed bg-slate-100 text-slate-500' : ''} ${className}`}
          {...props}
        />

        {TrailingIcon && (
          <button
            type="button"
            onClick={onTrailingIconClick}
            disabled={!onTrailingIconClick || disabled}
            className={`absolute right-3 flex items-center justify-center text-slate-400 ${
              onTrailingIconClick ? 'hover:text-slate-700 cursor-pointer' : 'pointer-events-none'
            }`}
          >
            <TrailingIcon className="w-4 h-4" />
          </button>
        )}
      </div>

      {error ? (
        <p className="text-[11px] text-rose-600 font-medium tracking-tight">{error}</p>
      ) : helperText ? (
        <p className="text-[11px] text-slate-500">{helperText}</p>
      ) : null}
    </div>
  );
});

export default Input;
