/**
 * The fixed words of a menu's public page in French and German (architecture 4.20, 3d). They are
 * not site locales, so they live here and not in `messages/*.json`; the type makes a missing word
 * fail the typecheck. The allergen names are those of Annex II of Regulation (EU) 1169/2011.
 */
import type { MenuLabels } from './menu';

export type MenuWords = MenuLabels & {
  report: string;
  /** The page's description when the menu has no intro nor address. */
  metaDescription: (name: string) => string;
  /** The language switcher's accessible name. */
  languages: string;
};

export const MENU_WORDS: Record<'fr' | 'de', MenuWords> = {
  fr: {
    jump: 'Catégories',
    soldOut: 'Épuisé',
    // French puts a non-breaking space before a colon.
    contains: 'Contient :',
    allergenNote: 'Si vous avez une allergie ou une intolérance, demandez-nous.',
    madeWith: 'Créé avec Codeqlick',
    report: 'Signaler cette carte',
    metaDescription: (name) => `Carte de ${name}.`,
    languages: 'Langues',
    hours: "Horaires d'ouverture",
    closed: 'Fermé',
    days: {
      mon: 'Lundi',
      tue: 'Mardi',
      wed: 'Mercredi',
      thu: 'Jeudi',
      fri: 'Vendredi',
      sat: 'Samedi',
      sun: 'Dimanche',
    },
    allergens: {
      gluten: 'Céréales contenant du gluten',
      crustaceans: 'Crustacés',
      eggs: 'Œufs',
      fish: 'Poissons',
      peanuts: 'Arachides',
      soybeans: 'Soja',
      milk: 'Lait',
      nuts: 'Fruits à coque',
      celery: 'Céleri',
      mustard: 'Moutarde',
      sesame: 'Graines de sésame',
      sulphites: 'Anhydride sulfureux et sulfites',
      lupin: 'Lupin',
      molluscs: 'Mollusques',
    },
  },
  de: {
    jump: 'Kategorien',
    soldOut: 'Ausverkauft',
    contains: 'Enthält:',
    allergenNote: 'Wenn Sie eine Allergie oder Unverträglichkeit haben, fragen Sie uns bitte.',
    madeWith: 'Erstellt mit Codeqlick',
    report: 'Diese Karte melden',
    metaDescription: (name) => `Karte von ${name}.`,
    languages: 'Sprachen',
    hours: 'Öffnungszeiten',
    closed: 'Geschlossen',
    days: {
      mon: 'Montag',
      tue: 'Dienstag',
      wed: 'Mittwoch',
      thu: 'Donnerstag',
      fri: 'Freitag',
      sat: 'Samstag',
      sun: 'Sonntag',
    },
    allergens: {
      gluten: 'Glutenhaltiges Getreide',
      crustaceans: 'Krebstiere',
      eggs: 'Eier',
      fish: 'Fische',
      peanuts: 'Erdnüsse',
      soybeans: 'Sojabohnen',
      milk: 'Milch',
      nuts: 'Schalenfrüchte',
      celery: 'Sellerie',
      mustard: 'Senf',
      sesame: 'Sesamsamen',
      sulphites: 'Schwefeldioxid und Sulphite',
      lupin: 'Lupinen',
      molluscs: 'Weichtiere',
    },
  },
};
