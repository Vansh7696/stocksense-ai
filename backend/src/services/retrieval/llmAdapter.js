/**
 * StockSense AI — Phase 3 Milestone 2: Optional Grounded LLM Adapter Interface
 *
 * M2 operates deterministically without requiring any LLM API key or external call.
 * This interface provides a strict contract for future Milestone 3 providers
 * (local Ollama or OpenAI-compatible endpoints) constrained strictly to cited evidence.
 */

export class DeterministicNoOpLlmAdapter {
  constructor() {
    this.provider = 'DETERMINISTIC_ONLY';
    this.configured = false;
  }

  getStatus() {
    return {
      provider: this.provider,
      configured: false,
      active: false,
      mode: 'DETERMINISTIC_EVIDENCE_ONLY',
    };
  }

  async synthesizeGroundedSummary() {
    return {
      supported: false,
      provider: this.provider,
      message: 'Conversational LLM synthesis is disabled in M2; returning deterministic evidence only.',
    };
  }
}

/**
 * Validates that any future assistant answer cites exclusively article IDs / URLs
 * returned in the grounded evidence set (blocks hallucinated references).
 */
export function validateEvidenceGrounding(citedEvidenceIds = [], retrievedEvidence = []) {
  const allowedIds = new Set(retrievedEvidence.map((e) => e.evidenceId));
  const invalidIds = citedEvidenceIds.filter((id) => !allowedIds.has(id));
  return {
    grounded: invalidIds.length === 0,
    validCitationsCount: citedEvidenceIds.length - invalidIds.length,
    invalidCitationIds: invalidIds,
  };
}

/**
 * Factory reading optional environment configuration without failing when unset.
 */
export function createLlmAdapter(env = process.env) {
  const provider = String(env.LLM_PROVIDER || 'DISABLED').toUpperCase().trim();
  const baseUrl = env.LLM_BASE_URL ? String(env.LLM_BASE_URL).trim() : null;
  const model = env.LLM_MODEL ? String(env.LLM_MODEL).trim() : null;

  if (provider === 'DISABLED' || !baseUrl) {
    return new DeterministicNoOpLlmAdapter();
  }

  return {
    provider,
    configured: true,
    baseUrl,
    model,
    getStatus() {
      return {
        provider,
        configured: true,
        active: false, // Deferred to M3 Assistant
        model: model || 'unassigned',
        mode: 'ADAPTER_PREPARED_ONLY',
      };
    },
    async synthesizeGroundedSummary() {
      return {
        supported: false,
        provider,
        message: 'LLM synthesis activation belongs to Milestone 3; M2 provides deterministic grounded retrieval only.',
      };
    },
  };
}

export default {
  DeterministicNoOpLlmAdapter,
  validateEvidenceGrounding,
  createLlmAdapter,
};
