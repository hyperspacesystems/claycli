// The endings the file of a page can have, written once for claycli. An ending needs a letter before
// its dot: `.hyperclay` alone is the hidden folder where versions are kept. The same list of
// example names is tested in every repo (test/fixtures/page-names.json).
const PAGE = /[^/]\.(?:html|htmlclay|hyperclay)$/i;

export const isPageName = (name) => PAGE.test(name);
export const isDocumentName = (name) => PAGE.test(name) || /[^/]\.htm$/i.test(name);
