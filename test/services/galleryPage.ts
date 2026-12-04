/** A gallery page with `n` distinct cards (each with an alternate-art printing). */
export function galleryPage(n: number): string {
  const items = Array.from({ length: n }, (_, i) => [0, 1].map((alt) => ({
    id: `ogn-${i}-${alt}`, name: `Card ${i}`, publicCode: `OGN-${String(i).padStart(3, '0')}${alt ? 'a' : ''}/298`,
    set: { value: { id: 'OGN', label: 'Origins' } }, cardType: { type: [{ id: 'unit', label: 'Unit' }] },
    domain: { values: [{ id: 'fury', label: 'Fury' }] }, energy: { value: { id: 2, label: '2' } }, might: { value: { id: 3, label: '3' } },
    text: { richText: { type: 'html', body: `<p>Ability number ${i}.</p>` } },
  }))).flat();
  const data = { props: { pageProps: { page: { blades: [{ type: 'riftboundCardGallery', cards: { items } }] } } } };
  return `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script>`;
}

