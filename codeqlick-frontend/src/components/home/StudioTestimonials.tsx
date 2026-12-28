import { getTranslations } from 'next-intl/server';
import { TestimonialQuote } from '@/components/content/TestimonialQuote';
import { Link } from '@/i18n/navigation';
import { listPortfolio } from '@/lib/api/portfolio';
import { listPublishedReviews } from '@/lib/api/reviews';
import type { Locale, PortfolioSummary } from '@/lib/api/types';
import home from '@/app/[locale]/(site)/page.module.css';

/** Case studies with a testimonial in this language. */
async function testimonials(locale: Locale): Promise<PortfolioSummary[]> {
  try {
    return (await listPortfolio({ locale, pageSize: 3, testimonials: true })).items;
  } catch {
    return [];
  }
}

/** What the studio's clients say, on the services page; left out without any (or without API). */
export async function StudioTestimonials({ locale }: { locale: Locale }) {
  const [t, tw, quotes, reviews] = await Promise.all([
    getTranslations({ locale, namespace: 'Home' }),
    getTranslations({ locale, namespace: 'Work' }),
    testimonials(locale),
    listPublishedReviews(locale, 3),
  ]);
  // Case-study testimonials first, then clients' reviews: three at most.
  const reviewQuotes = reviews.slice(0, Math.max(0, 3 - quotes.length));
  if (quotes.length + reviewQuotes.length === 0) return null;

  return (
    <section
      className={`wrap ${home.section} ${home.testimonials}`}
      aria-labelledby="testimonials-title"
    >
      <div className={home.intro}>
        <p className="eyebrow">{t('testimonials.eyebrow')}</p>
        <h2 id="testimonials-title" className={home.title}>
          {t('testimonials.title')}
        </h2>
      </div>
      <ul className={home.testimonialList}>
        {quotes.map((item) =>
          item.testimonial ? (
            <li key={item.slug}>
              <TestimonialQuote testimonial={item.testimonial} className={home.testimonialCard}>
                <Link href={`/work/${item.slug}`} className={home.more}>
                  {tw('viewCase')}
                  <span className="visually-hidden"> — {item.title}</span>
                </Link>
              </TestimonialQuote>
            </li>
          ) : null,
        )}
        {reviewQuotes.map((review) => (
          <li key={`${review.author}-${review.quote.slice(0, 20)}`}>
            <TestimonialQuote testimonial={review} className={home.testimonialCard} />
          </li>
        ))}
      </ul>
    </section>
  );
}
