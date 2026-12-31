import { StandardSchemaValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import helmet, { type HelmetOptions } from 'helmet';
import { Logger } from 'nestjs-pino';
import { ProblemDetailsFilter } from './common/filters/problem-details.filter.js';
import { largeJsonBody } from './common/large-json-body.js';
import { AppConfigService } from './config/app-config.service.js';
import { REPORT_BODY_MAX } from './modules/cloud/cloud-runner-report.js';
import { ErrorsService } from './modules/errors/errors.service.js';

/** Routes any page may call from a browser (Cloud's forms, heartbeats, status, analytics, public keys and the `codeqlick.json` schema, 4.13). */
export const PUBLIC_CORS_PATH = /^\/v1\/cloud\/(forms|heartbeats|status|analytics|kv|schema)\//;

/**
 * The API's protective headers (architecture 6.4, decision 109). It answers JSON, so its policy
 * allows nothing; the few routes that serve a page or a file other sites load set their own
 * (Cloud's password page, the drafts' sandbox, `Cross-Origin-Resource-Policy: cross-origin` on
 * the analytics script and badges). Outside production no CSP, for Swagger UI.
 */
export function securityHeaders(production: boolean): HelmetOptions {
  return {
    contentSecurityPolicy: production
      ? {
          useDefaults: false,
          directives: {
            defaultSrc: ["'none'"],
            // The small result pages of the form endpoints style themselves inline.
            styleSrc: ["'unsafe-inline'"],
            baseUri: ["'none'"],
            formAction: ["'none'"],
            frameAncestors: ["'none'"],
          },
        }
      : false,
    strictTransportSecurity: { maxAge: 31_536_000, includeSubDomains: true, preload: false },
    xFrameOptions: { action: 'deny' },
    referrerPolicy: { policy: 'no-referrer' },
    crossOriginOpenerPolicy: { policy: 'same-origin' },
    crossOriginResourcePolicy: { policy: 'same-origin' },
  };
}

/**
 * Cross-cutting HTTP setup shared by main.ts and the e2e tests, so tests exercise exactly
 * the same pipeline as production.
 */
export function configureApp(app: NestExpressApplication): void {
  const config = app.get(AppConfigService);

  app.useLogger(app.get(Logger));
  // Behind Nginx: trust the first proxy hop so req.ip (rate limiting, sessions) is the client's.
  app.set('trust proxy', 1);
  app.use(helmet(securityHeaders(config.isProduction)));
  app.enableCors((request, callback) => {
    // Cloud's public endpoints (forms, heartbeats, status) are called from anyone's pages: any
    // origin may ask, and each route checks the origins it accepts (no credentials anywhere).
    const path = (request as { path?: string }).path ?? request.url ?? '';
    callback(null, {
      origin: PUBLIC_CORS_PATH.test(path) ? true : config.corsOrigins,
      credentials: false,
    });
  });
  // Cloud's analytics tracker posts its events as text/plain JSON (no CORS preflight).
  app.useBodyParser('text', { limit: '4kb' });
  // A `.env` import may hold 256 KB (more once escaped in JSON); every other JSON body keeps the
  // global parser's 100 KB. Registered before that parser, which Nest adds on init.
  app.use(largeJsonBody(/^\/v1\/cloud\/projects\/[^/]+\/env\/import$/, 1024 * 1024));
  // A menu's content may be up to 200 KB (architecture 4.20); its body limit is 256 KB.
  app.use(
    largeJsonBody(/^\/v1\/menus(?:\/[0-9a-f-]{36}(?:\/content)?)?$/, 256 * 1024, [
      'POST',
      'PUT',
      'PATCH',
    ]),
  );
  // The apps' runner reports up to 256 KB. Only a call that carries a token of its kind is read
  // that far: any other keeps the global 100 KB, and the guard refuses it after.
  const runnerBody = largeJsonBody(/^\/v1\/cloud\/runner\/sync$/, REPORT_BODY_MAX);
  app.use((req: Request, res: Response, next: NextFunction) =>
    (req.headers.authorization ?? '').startsWith('Bearer cqr_')
      ? runnerBody(req, res, next)
      : next(),
  );
  app.setGlobalPrefix('v1');
  app.useGlobalPipes(new StandardSchemaValidationPipe());
  app.useGlobalFilters(new ProblemDetailsFilter(app.get(ErrorsService, { strict: false })));
  app.enableShutdownHooks();
}
