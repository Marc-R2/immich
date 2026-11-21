import { buildSearchDocument, type SearchDocumentSource } from 'src/utils/search-document.js';

const source = (overrides: Partial<SearchDocumentSource> = {}): SearchDocumentSource => ({
  description: null,
  people: [],
  city: null,
  state: null,
  country: null,
  localDateTime: null,
  ...overrides,
});

describe(buildSearchDocument.name, () => {
  it('should return null without description, people or place', () => {
    expect(buildSearchDocument(source({ localDateTime: new Date('2024-07-14T12:00:00Z') }), 'de')).toBeNull();
  });

  it('should combine description, people, place and date in german', () => {
    const document = buildSearchDocument(
      source({
        description: '  Cora steht am Strand.  ',
        people: ['Cora', 'Marc', 'Cora', ' '],
        city: 'Hamburg',
        state: 'Hamburg',
        country: 'Deutschland',
        localDateTime: new Date('2024-07-14T23:30:00Z'),
      }),
      'de',
    );

    expect(document).toBe(
      [
        'Cora steht am Strand.',
        'Personen: Cora, Marc',
        'Ort: Hamburg, Deutschland',
        'Aufgenommen: Juli 2024 (Sommer)',
      ].join('\n'),
    );
  });

  it('should use english labels for unknown locales', () => {
    expect(buildSearchDocument(source({ people: ['Cora'], localDateTime: '2023-12-24T18:00:00.000Z' }), 'xx')).toBe(
      ['People: Cora', 'Taken: December 2023 (winter)'].join('\n'),
    );
  });

  it.each([
    ['2024-01-10T00:00:00Z', 'Winter'],
    ['2024-03-01T00:00:00Z', 'Frühling'],
    ['2024-06-01T00:00:00Z', 'Sommer'],
    ['2024-09-01T00:00:00Z', 'Herbst'],
    ['2024-11-30T00:00:00Z', 'Herbst'],
    ['2024-12-01T00:00:00Z', 'Winter'],
  ])('should map %s to %s', (date, season) => {
    expect(buildSearchDocument(source({ city: 'Bremen', localDateTime: date }), 'de')).toContain(`(${season})`);
  });

  it('should skip an invalid date', () => {
    expect(buildSearchDocument(source({ city: 'Bremen', localDateTime: 'not a date' }), 'de')).toBe('Ort: Bremen');
  });
});
