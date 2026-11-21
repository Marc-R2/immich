import { DateTime } from 'luxon';

export const SEARCH_DOCUMENT_VERSION = 'v1';

export type SearchDocumentSource = {
  description: string | null;
  people: string[];
  city: string | null;
  state: string | null;
  country: string | null;
  localDateTime: Date | string | null;
};

type SearchDocumentLabels = {
  people: string;
  place: string;
  taken: string;
  seasons: [winter: string, spring: string, summer: string, autumn: string];
};

const LABELS: Record<string, SearchDocumentLabels> = {
  de: { people: 'Personen', place: 'Ort', taken: 'Aufgenommen', seasons: ['Winter', 'Frühling', 'Sommer', 'Herbst'] },
  en: { people: 'People', place: 'Place', taken: 'Taken', seasons: ['winter', 'spring', 'summer', 'autumn'] },
};

const getLabels = (locale: string) => LABELS[locale.split('-', 1)[0]] ?? LABELS.en;

const seasonIndex = (month: number) => Math.floor((month % 12) / 3);

const toDateTime = (value: Date | string) =>
  value instanceof Date ? DateTime.fromJSDate(value, { zone: 'utc' }) : DateTime.fromISO(value, { zone: 'utc' });

const formatTaken = (value: Date | string, locale: string, labels: SearchDocumentLabels) => {
  const date = toDateTime(value);
  if (!date.isValid) {
    return null;
  }
  return `${date.setLocale(locale).toFormat('LLLL yyyy')} (${labels.seasons[seasonIndex(date.month)]})`;
};

const unique = (values: Array<string | null>) => [
  ...new Set(values.map((value) => value?.trim()).filter((value): value is string => !!value)),
];

export const buildSearchDocument = (source: SearchDocumentSource, locale: string): string | null => {
  const description = source.description?.trim() ?? '';
  const people = unique(source.people);
  const place = unique([source.city, source.state, source.country]);

  if (!description && people.length === 0 && place.length === 0) {
    return null;
  }

  const labels = getLabels(locale);
  const taken = source.localDateTime ? formatTaken(source.localDateTime, locale, labels) : null;

  return [
    description,
    people.length > 0 ? `${labels.people}: ${people.join(', ')}` : '',
    place.length > 0 ? `${labels.place}: ${place.join(', ')}` : '',
    taken ? `${labels.taken}: ${taken}` : '',
  ]
    .filter((line) => line.length > 0)
    .join('\n');
};
