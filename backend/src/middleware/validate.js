import { ZodError } from 'zod';
import { AppError } from './errorHandler.js';

function isZodIssueList(list) {
  return (
    Array.isArray(list) &&
    list.length > 0 &&
    list.every(
      (item) =>
        item &&
        typeof item === 'object' &&
        Array.isArray(item.path) &&
        typeof item.message === 'string'
    )
  );
}

/**
 * Extracts validation issues from Zod 3 (`error.errors` / `error.issues`) or
 * Zod 4 (`error.issues`) errors, preferring `error.issues` when present.
 * Returns null for non-Zod exceptions so unrelated errors are never mislabeled.
 */
export function extractZodIssues(error) {
  if (!error || typeof error !== 'object') {
    return null;
  }

  const hasZodIdentity = error instanceof ZodError || error.name === 'ZodError';

  if (Array.isArray(error.issues) && (hasZodIdentity || isZodIssueList(error.issues))) {
    return error.issues;
  }

  if (Array.isArray(error.errors) && (hasZodIdentity || isZodIssueList(error.errors))) {
    return error.errors;
  }

  return null;
}

export const validate = (schema, source = 'body') => {
  return (req, res, next) => {
    try {
      const dataToValidate = req[source];
      const parsed = schema.parse(dataToValidate);
      req[source] = parsed;
      next();
    } catch (error) {
      const issues = extractZodIssues(error);
      if (issues) {
        const validationIssues = issues.map((err) => ({
          field: Array.isArray(err.path) ? err.path.join('.') : '',
          message: err.message,
        }));
        return next(new AppError('Request validation failed', 400, 'VALIDATION_ERROR', validationIssues));
      }
      return next(new AppError('Invalid request payload', 400, 'BAD_REQUEST'));
    }
  };
};
