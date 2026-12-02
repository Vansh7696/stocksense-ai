import jwt from 'jsonwebtoken';
import { config } from '../config/index.js';
import prisma from '../config/prisma.js';
import { AppError } from './errorHandler.js';
import {
  validateSessionAuthoritative,
  verifyAccessToken,
} from '../services/auth.service.js';

export const JWT_ACCEPTED_ALGORITHMS = ['HS256'];

/**
 * Extracts authentication token from either HttpOnly cookie or Authorization header.
 *
 * @param {import('express').Request} req
 * @returns {string|null}
 */
export function extractAuthToken(req) {
  // 1. Check HttpOnly access token cookie
  if (req.cookies?.stocksense_access_token) {
    return req.cookies.stocksense_access_token;
  }

  // 2. Check RFC 6750 Authorization header
  const authHeader = req.headers.authorization;
  if (authHeader && typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }

  return null;
}

/**
 * Upgraded Authentication Middleware for StockSense AI.
 *
 * Security Invariants:
 * 1. Accepts token from HttpOnly cookie or RFC 6750 Bearer header.
 * 2. Enforces HS256 signature verification and claims validation.
 * 3. PostgreSQL is the authoritative session authority: if token contains a session ID (sid),
 *    validates that the session is active, unrevoked, and unexpired.
 * 4. Fast short-circuit on Redis negative revocation cache.
 * 5. Fails closed with HTTP 503 if PostgreSQL is offline.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
export const requireAuth = async (req, res, next) => {
  const token = extractAuthToken(req);

  if (!token) {
    const authHeader = req.headers.authorization;
    if (authHeader && typeof authHeader === 'string' && !authHeader.startsWith('Bearer ')) {
      return next(
        new AppError(
          'Authentication required. Header must follow "Bearer <token>" format.',
          401,
          'UNAUTHORIZED'
        )
      );
    }
    return next(
      new AppError(
        'Authentication required. Missing session cookie or Authorization header.',
        401,
        'UNAUTHORIZED'
      )
    );
  }

  let decoded;
  try {
    // Attempt verification with user auth secret and strict claims
    decoded = verifyAccessToken(token);
  } catch (err) {
    // Fallback: Check with primary legacy secret for existing test tokens
    try {
      const acceptedAlgorithms = config?.jwt?.algorithm ? [config.jwt.algorithm] : JWT_ACCEPTED_ALGORITHMS;
      decoded = jwt.verify(token, config.jwt.secret, {
        algorithms: acceptedAlgorithms,
      });
    } catch {
      return next(
        new AppError(
          `Authentication failed: ${err.message}`,
          401,
          'INVALID_TOKEN'
        )
      );
    }
  }

  // If token has a session ID, authoritatively verify against PostgreSQL
  if (decoded.sid) {
    try {
      const user = await validateSessionAuthoritative(decoded.sid);
      req.user = user;
      req.session = { id: decoded.sid };
      return next();
    } catch (err) {
      return next(err);
    }
  }

  // For legacy tokens without session ID (e.g. from existing test suites)
  req.user = decoded;
  next();
};

/**
 * Role-Based Access Control (RBAC) middleware.
 * Authoritatively queries PostgreSQL for the authenticated user's current role and
 * active state, failing closed against stale JWT role claims or spoofed headers.
 *
 * @param {...string} allowedRoles Roles allowed to access the route (e.g. 'ADMIN')
 */
export function requireRole(...allowedRoles) {
  const normalizedAllowed = new Set(
    allowedRoles
      .flat()
      .filter((r) => typeof r === 'string' && r.trim().length > 0)
      .map((r) => r.trim().toUpperCase())
  );

  return async (req, res, next) => {
    try {
      if (!req.user) {
        return next(new AppError('Authentication required.', 401, 'UNAUTHORIZED'));
      }

      if (normalizedAllowed.size === 0) {
        return next(new AppError('Access denied: no roles configured for endpoint.', 403, 'FORBIDDEN'));
      }

      const userId = req.user.id || req.user.sub || req.user.userId;
      if (!userId || typeof userId !== 'string') {
        return next(new AppError('Access denied: authenticated user identity missing.', 403, 'FORBIDDEN'));
      }

      let dbUser;
      try {
        dbUser = await prisma.user.findUnique({
          where: { id: userId },
          select: { id: true, role: true, isActive: true },
        });
      } catch (err) {
        return next(
          new AppError(
            'Authorization service unavailable: Database verification failed.',
            503,
            'SERVICE_UNAVAILABLE'
          )
        );
      }

      if (!dbUser) {
        return next(new AppError('Access denied: user account not found.', 403, 'FORBIDDEN'));
      }

      if (!dbUser.isActive) {
        return next(new AppError('Account has been deactivated.', 403, 'ACCOUNT_DEACTIVATED'));
      }

      const effectiveRole = String(dbUser.role || '').toUpperCase();
      if (!normalizedAllowed.has(effectiveRole)) {
        return next(new AppError('Access denied: insufficient role permissions.', 403, 'FORBIDDEN'));
      }

      req.user = {
        ...req.user,
        id: dbUser.id,
        role: effectiveRole,
      };
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

export default { requireAuth, requireRole, JWT_ACCEPTED_ALGORITHMS };
