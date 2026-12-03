import type { ApiLocale } from '../../common/schemas/common.schemas.js';
import type { AppConfigService } from '../../config/app-config.service.js';
import {
  unsubscribeLinks,
  type UnsubscribeKind,
  type UnsubscribeLinks,
} from './unsubscribe-token.js';

/**
 * The footer and header links of one person's optional email of one kind (architecture 4.3,
 * decisions 70 and 152): one-click unsubscribe, the page, and the account site's "Email settings".
 */
export function optionalEmailLinks(
  config: AppConfigService,
  userId: string,
  kind: UnsubscribeKind,
  locale: ApiLocale,
): UnsubscribeLinks {
  return unsubscribeLinks({ userId, kind }, locale, {
    secret: config.jwtAccessSecret,
    publicApiUrl: config.publicApiUrl,
    siteUrl: config.siteUrl,
    accountUrl: config.accountUrl,
  });
}
