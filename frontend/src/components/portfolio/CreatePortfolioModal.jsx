import React, { useState, useEffect } from 'react';
import { X, Briefcase, Wallet, AlertCircle } from 'lucide-react';
import { Button, Badge } from '../ui';

export default function CreatePortfolioModal({
  isOpen,
  onClose,
  onSubmit,
  defaultType = 'MANUAL',
  allowTypeSelection = true,
  initialPortfolio = null,
}) {
  const isEditing = Boolean(initialPortfolio);
  const [name, setName] = useState(initialPortfolio?.name || '');
  const [description, setDescription] = useState(initialPortfolio?.description || '');
  const [portfolioType, setPortfolioType] = useState(initialPortfolio?.portfolioType || defaultType);
  const [isDefault, setIsDefault] = useState(Boolean(initialPortfolio?.isDefault));
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!isOpen) return;
    setName(initialPortfolio?.name || '');
    setDescription(initialPortfolio?.description || '');
    setPortfolioType(initialPortfolio?.portfolioType || defaultType);
    setIsDefault(Boolean(initialPortfolio?.isDefault));
    setError(null);
  }, [isOpen, initialPortfolio, defaultType]);

  if (!isOpen) return null;

  const handleSubmit = async (e) => {
    e.preventDefault();
    const cleanName = name.trim();
    if (!cleanName) {
      setError('Portfolio name is required.');
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      await onSubmit({
        name: cleanName,
        description: description.trim() || null,
        portfolioType: isEditing ? undefined : portfolioType,
        isDefault,
      });
      onClose();
    } catch (err) {
      setError(err?.message || 'Unable to save portfolio.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-label={isEditing ? 'Edit Portfolio' : 'Create New Portfolio'}
    >
      <div className="w-full max-w-lg rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-50/70">
          <div className="flex items-center gap-2.5">
            <Briefcase className="w-5 h-5 text-blue-600" />
            <h2 className="text-base font-bold text-slate-900">
              {isEditing ? 'Update Portfolio Settings' : 'Create Portfolio'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close portfolio modal"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {error && (
            <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {!isEditing && allowTypeSelection && (
            <div>
              <label className="block text-xs font-mono uppercase tracking-wider text-slate-500 mb-2">
                Portfolio Mode
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => setPortfolioType('MANUAL')}
                  className={`p-3 rounded-xl border text-left transition-all ${
                    portfolioType === 'MANUAL'
                      ? 'border-blue-500 bg-blue-50 text-slate-900 shadow-xs'
                      : 'border-slate-200 bg-slate-50 text-slate-600 hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold">MANUAL</span>
                    <Badge variant="info" size="sm">Holdings</Badge>
                  </div>
                  <p className="text-[11px] text-slate-500 mt-1">
                    Track real/custom holdings with cost basis. Zero virtual cash.
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setPortfolioType('PAPER_TRADING')}
                  className={`p-3 rounded-xl border text-left transition-all ${
                    portfolioType === 'PAPER_TRADING'
                      ? 'border-purple-500 bg-purple-50 text-slate-900 shadow-xs'
                      : 'border-slate-200 bg-slate-50 text-slate-600 hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold">PAPER TRADING</span>
                    <Badge variant="purple" size="sm">Simulator</Badge>
                  </div>
                  <p className="text-[11px] text-slate-500 mt-1">
                    Starts with fixed ₹10,00,000 virtual cash & audited ledger.
                  </p>
                </button>
              </div>
            </div>
          )}

          {!isEditing && portfolioType === 'PAPER_TRADING' && (
            <div className="p-3 rounded-xl bg-purple-50 border border-purple-200 flex items-start gap-2.5 text-xs text-purple-800">
              <Wallet className="w-4 h-4 text-purple-600 shrink-0 mt-0.5" />
              <div>
                Initialized atomically with <strong>₹10,00,000.00</strong> simulated virtual cash using persisted 1D EOD closing prices only.
              </div>
            </div>
          )}

          <div>
            <label htmlFor="portfolio-name-input" className="block text-xs font-mono uppercase tracking-wider text-slate-500 mb-1.5">
              Portfolio Name
            </label>
            <input
              id="portfolio-name-input"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={portfolioType === 'PAPER_TRADING' ? 'e.g. NSE EOD Paper Desk' : 'e.g. Core Long-Term Basket'}
              maxLength={120}
              required
              className="w-full px-3.5 py-2 rounded-lg bg-white border border-slate-300 text-sm text-slate-900 placeholder-slate-400 focus:outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15"
            />
          </div>

          <div>
            <label htmlFor="portfolio-desc-input" className="block text-xs font-mono uppercase tracking-wider text-slate-500 mb-1.5">
              Description (Optional)
            </label>
            <textarea
              id="portfolio-desc-input"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Investment thesis or simulation notes..."
              rows={2}
              maxLength={500}
              className="w-full px-3.5 py-2 rounded-lg bg-white border border-slate-300 text-sm text-slate-900 placeholder-slate-400 focus:outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15"
            />
          </div>

          <label className="flex items-center gap-2.5 text-xs text-slate-700 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={isDefault}
              onChange={(e) => setIsDefault(e.target.checked)}
              className="rounded border-slate-300 bg-white text-blue-600 focus:ring-blue-500"
            />
            <span>Set as default active portfolio</span>
          </label>

          <div className="pt-2 flex items-center justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" size="sm" loading={submitting}>
              {isEditing ? 'Save Changes' : 'Create Portfolio'}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
