/* =========================================================
   NOVELLOW
   LOOKING UP A SERIES

   Asks Open Library (the Internet Archive's free catalogue)
   which series a book belongs to, and every book in that
   series in order. Nothing is stored: answers are kept for
   this visit only (memory and this tab's session), so the
   catalogue isn't asked twice.

     findSeries({ title, author })
       → { key, name, number } or null (key is null when the
         series is only noted on the book's editions)
     seriesBooks(key, { author })
     seriesBooksByName(name, { author })
       → [{ number, title, author, year, cover, coverLarge, isbn }]

   Many books carry their series only on their editions ("Dungeon
   Crawler Carl, Book 4"), not linked as a series; those are found
   by that note, and numbered from it.

   Books other readers shared (shared-books.js), each with a
   checked ISBN, fill gaps: a book's series when the catalogue
   doesn't know it, and numbers missing from a series
   (seriesOf / booksInSeriesOf).
========================================================= */

import { searchShared, sharedSeries } from "./shared-books.js?v=__VERSION__";


const SEARCH =
    "https://openlibrary.org/search.json";

const memory =
    new Map();

function remembered(id) {
    if (memory.has(id)) return memory.get(id);
    try {
        const raw = sessionStorage.getItem(`novellow-series:${id}`);
        if (raw) {
            const value = JSON.parse(raw);
            memory.set(id, value);
            return value;
        }
    }
    catch {
        // Private browsing: memory only.
    }
    return undefined;
}

function remember(id, value) {
    memory.set(id, value);
    try {
        sessionStorage.setItem(`novellow-series:${id}`, JSON.stringify(value));
    }
    catch {
        // Full or unavailable: memory only.
    }
    return value;
}


export const simple = (text) =>
    String(text || "")
        .toLowerCase()
        .normalize("NFKD").replace(/[̀-ͯ]/g, "")
        .replace(/&/g, " and ")
        .replace(/[^a-z0-9]+/g, " ")
        .replace(/^(the|a|an) /, "")
        .trim();

const surname = (name) =>
    simple(name).split(" ").pop() || "";

// A single place in a series ("2", "0.5"), not "1-4" or "book 1".
function position(text) {
    const match = String(text ?? "").trim().match(/^(\d{1,3}(?:\.\d)?)$/);
    return match ? Number(match[1]) : null;
}

// Boxed sets, omnibuses and companion books aren't one book.
const NOT_ONE_BOOK =
    /\[|\s\/\s|box(ed)?\s*set|collection|omnibus|bundle|trilogy|\b\d+\s*books?\b|books?\s*\d+\s*[-–&]\s*\d+|\bseries\b|coloring|colouring|companion|guide to|summary|study guide|sampler|preview/i;


async function ask(params) {
    const response =
        await fetch(`${SEARCH}?${new URLSearchParams(params)}`);
    if (!response.ok) {
        throw new Error(`Open Library ${response.status}`);
    }
    return (await response.json()).docs || [];
}

const pause = (ms) =>
    new Promise((resolve) => setTimeout(resolve, ms));

// The series notes on a work's editions ("Dungeon Crawler Carl,
// Book 4", "Dungeon Crawler Carl ; 4").
async function editionNotes(workKey) {
    const response =
        await fetch(`https://openlibrary.org${workKey}/editions.json?limit=50`);
    if (!response.ok) {
        throw new Error(`Open Library ${response.status}`);
    }
    return ((await response.json()).entries || []).flatMap((edition) => edition.series || []).filter((note) => typeof note === "string");
}

const ROMAN = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10, xi: 11, xii: 12 };

// The number in a series note, if it has one.
function noteNumber(note) {
    const text = note.toLowerCase();
    const said =
        text.match(/(?:book|bk\.?|vol\.?|volume|no\.?|number|#|;|,|\()\s*(\d{1,3}(?:\.\d)?)\b/)
        || text.match(/\b(\d{1,3})\s*\)?\s*$/);
    if (said) return Number(said[1]);
    const roman = text.match(/\b(i{1,3}|iv|vi{0,3}|ix|x|xi{1,2})\s*$/);
    return roman ? ROMAN[roman[1]] ?? null : null;
}

// A series note without its number ("Dungeon Crawler Carl").
const noteName = (note) =>
    note
        .replace(/\s*[,;:(#-]?\s*(book|bk\.?|vol\.?|volume|no\.?|number|#)?\s*\d{1,3}(\.\d)?\)?\s*$/i, "")
        .replace(/\s+(i{1,3}|iv|vi{0,3}|ix|x|xi{1,2})\s*$/i, "")
        .replace(/[\s,;:]+$/, "")
        .trim();

// Publishers' own lines of books (a "Classics" list, a library,
// a numbered collection) are noted on editions too; they aren't a
// story's series.
const PUBLISHER_LINE =
    /librar|classic|collection|colecci|colec\.|biblioteca|bibliot|edition|editions|literatur|literary|casebook|essential|reading|readers|presented by|penguin|vintage|oxford|signet|bantam|dover|everyman|modern library|wordsworth|puffin|scholastic|kobo|\bbooks?\b|\bno\.|\bnum\.|\bn\.|--|sección|serie |colección|universales|tome|band |sammlung|reihe|[^\x00-\x7F\u00C0-\u017F’']/i;

// A book's number in a story's series stays small.
const plausible = (n) => n === null || (n >= 0 && n <= 80);

const mostCommon = (values) => {
    const counts = new Map();
    values.forEach((value) => counts.set(value, (counts.get(value) || 0) + 1));
    return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
};


/*
    Which series a book is in, and its number. Only a match on
    the title (and the author, when there is one) counts.
*/
export async function findSeries({ title, author }) {

    let found = null;
    let trouble = null;

    try {
        found = await catalogueSeries({ title, author });
    }
    catch (error) {
        trouble = error;
    }

    if (found) return found;

    // Not in the catalogue: perhaps a reader shared it, with its
    // series (checked by ISBN, approved before anyone sees it).
    const wanted = simple(title);
    const by = surname(author);

    const shared =
        wanted
            ? (await searchShared(title)).find((item) =>
                item.series
                && simple(item.title) === wanted
                && (!by || surname(item.author) === by))
            : null;

    if (shared) return { key: null, name: shared.series, number: shared.seriesNumber };

    if (trouble) throw trouble;

    return null;

}


async function catalogueSeries({ title, author }) {

    const id = `book:${simple(title)}|${surname(author)}`;
    const known = remembered(id);
    if (known !== undefined) return known;

    if (!simple(title)) return null;

    const params = { title, limit: "8", fields: "key,title,author_name,series_key,series_name,series_position" };
    if (author) params.author = author;

    const docs = await ask(params);

    const wanted = simple(title);
    const by = surname(author);

    const doc =
        docs.find((item) =>
            item.series_key?.length
            && simple(item.title) === wanted
            && (!by || (item.author_name || []).some((name) => surname(name) === by))
        )
        || docs.find((item) =>
            item.series_key?.length
            && (simple(item.title).startsWith(wanted) || wanted.startsWith(simple(item.title)))
            && (!by || (item.author_name || []).some((name) => surname(name) === by))
            && !NOT_ONE_BOOK.test(item.title)
        );

    if (!doc) {

        // Not linked as a series: perhaps its editions say so.
        const work =
            docs.find((item) => simple(item.title) === wanted && (!by || (item.author_name || []).some((name) => surname(name) === by)));

        if (!work?.key) return remember(id, null);

        const notes = await editionNotes(work.key);

        const names =
            notes.map(noteName).filter((text) => text.length > 2 && !/^\d+$/.test(text) && !PUBLISHER_LINE.test(text));

        const name = mostCommon(names);

        // Noted on at least two editions, and on most of the
        // editions that note a series of this kind.
        const count = names.filter((text) => simple(text) === simple(name)).length;

        if (!name || count < 2 || count < names.length * 0.4) return remember(id, null);

        const numbers = notes.filter((note) => simple(noteName(note)) === simple(name)).map(noteNumber).filter((n) => n !== null);
        const number = numbers.length ? mostCommon(numbers) : null;

        if (!plausible(number)) return remember(id, null);

        // And the catalogue has other books by the same author
        // under that name: a series, not one book's note.
        if (by) {
            const others = await ask({ q: `series:"${name.replace(/"/g, "")}"`, author, limit: "5", fields: "key,title" });
            if (others.filter((item) => !NOT_ONE_BOOK.test(item.title)).length < 2) return remember(id, null);
        }

        return remember(id, { key: null, name, number });

    }

    return remember(id, {
        key: doc.series_key[0],
        name: doc.series_name?.[0] || "",
        number: position(doc.series_position?.[0])
    });

}


/*
    Every book in a series, in order: one per number (the one
    with the most editions, so a reissue or a fan book doesn't
    take its place), by the series' own author.
*/
export async function seriesBooks(key, { author = "" } = {}) {

    const id = `series:${key}`;
    const known = remembered(id);
    if (known !== undefined) return known;

    const docs = await ask({
        q: `series_key:${key}`,
        limit: "100",
        fields: "key,title,author_name,series_position,first_publish_year,cover_i,edition_count,isbn"
    });

    // The series' author: the one asked for, or the one most of
    // its books share.
    const counts = {};
    docs.forEach((doc) => (doc.author_name || []).forEach((name) => { counts[surname(name)] = (counts[surname(name)] || 0) + 1; }));
    const main = surname(author) || Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] || "";

    const best = new Map();

    docs.forEach((doc) => {
        const number = position(doc.series_position?.[0]);
        if (number === null || NOT_ONE_BOOK.test(doc.title)) return;
        if (main && !(doc.author_name || []).some((name) => surname(name) === main)) return;
        const held = best.get(number);
        if (!held || (doc.edition_count || 0) > (held.edition_count || 0)) best.set(number, doc);
    });

    const books =
        [...best.entries()]
            .sort((a, b) => a[0] - b[0])
            .map(([number, doc]) => ({
                number,
                title: doc.title,
                author: doc.author_name?.[0] || "",
                year: doc.first_publish_year || null,
                isbn: doc.isbn?.find((isbn) => isbn.length === 13) || null,
                cover: doc.cover_i ? `https://covers.openlibrary.org/b/id/${doc.cover_i}-M.jpg` : null,
                coverLarge: doc.cover_i ? `https://covers.openlibrary.org/b/id/${doc.cover_i}-L.jpg` : null
            }));

    return remember(id, books);

}



/*
    A series only noted on its books' editions: the works with
    that note, each numbered from its editions' notes. Newer books
    with no number yet follow on in order of publication, but only
    when the numbered ones run unbroken from the start (otherwise a
    guess could put a book in the wrong place, so it's left out).
*/
export async function seriesBooksByName(name, { author = "" } = {}) {

    const id = `named:${simple(name)}|${surname(author)}`;
    const known = remembered(id);
    if (known !== undefined) return known;

    if (!simple(name) || PUBLISHER_LINE.test(name)) return remember(id, []);

    const params = {
        q: `series:"${String(name).replace(/"/g, "")}"`,
        limit: "40",
        fields: "key,title,author_name,first_publish_year,cover_i,edition_count,isbn"
    };
    if (author) params.author = author;

    const by = surname(author);

    const docs =
        (await ask(params))
            .filter((doc) => !NOT_ONE_BOOK.test(doc.title))
            .filter((doc) => !by || (doc.author_name || []).some((person) => surname(person) === by))
            .slice(0, 24);

    const numbered = [];
    const unnumbered = [];

    for (const doc of docs) {
        const notes = (await editionNotes(doc.key)).filter((note) => simple(noteName(note)) === simple(name));
        const numbers = notes.map(noteNumber).filter((n) => n !== null);
        (numbers.length ? numbered : unnumbered).push({ doc, number: numbers.length ? mostCommon(numbers) : null });
        await pause(150);
    }

    // One book per number: the one with the most editions.
    const best = new Map();
    numbered.filter((entry) => plausible(entry.number)).forEach((entry) => {
        const held = best.get(entry.number);
        if (!held || (entry.doc.edition_count || 0) > (held.doc.edition_count || 0)) best.set(entry.number, entry);
    });

    const places = [...best.keys()].filter((n) => Number.isInteger(n) && n >= 1).sort((a, b) => a - b);
    const unbroken = places.length >= 3 && places.every((n, index) => n === index + 1);

    if (unbroken) {
        const lastYear = Math.max(...places.map((n) => best.get(n).doc.first_publish_year || 0));
        unnumbered
            .filter((entry) => (entry.doc.first_publish_year || 0) >= lastYear)
            .sort((a, b) => (a.doc.first_publish_year || 0) - (b.doc.first_publish_year || 0))
            .forEach((entry, index) => best.set(places.length + index + 1, entry));
    }

    const books =
        [...best.entries()]
            .sort((a, b) => a[0] - b[0])
            .map(([number, { doc }]) => ({
                number,
                title: doc.title,
                author: doc.author_name?.[0] || "",
                year: doc.first_publish_year || null,
                isbn: doc.isbn?.find((isbn) => isbn.length === 13) || null,
                cover: doc.cover_i ? `https://covers.openlibrary.org/b/id/${doc.cover_i}-M.jpg` : null,
                coverLarge: doc.cover_i ? `https://covers.openlibrary.org/b/id/${doc.cover_i}-L.jpg` : null
            }));

    return remember(id, books);

}



// The same series however it was typed ("The Wheel of Time",
// "wheel of time ").
export function seriesKey(name) {
    return String(name || "").trim().toLowerCase().replace(/^the\s+/, "").replace(/\s+/g, " ");
}


/*
    Every book in the series a book of the reader's belongs to,
    from the catalogue: linked as a series, or noted on editions,
    or by the name the reader gave it. [] if none is known.
*/
export async function booksInSeriesOf({ title, author = "", series = "" }) {
    return (await seriesOf({ title, author, series })).books;
}


/*
    The same, with the series' name: { books, name }. Books other
    readers shared fill in numbers the catalogue is missing (and a
    missing ISBN or cover); a series only readers have shared
    still comes back. Throws only if the catalogue couldn't be
    reached and no reader shared any of the series.
*/
export async function seriesOf({ title, author = "", series = "" }) {

    let books = [];
    let name = series;
    let trouble = null;

    try {

        const found =
            await findSeries({ title, author });

        name = found?.name || series;

        books =
            found?.key ? await seriesBooks(found.key, { author }) : [];

        if (!books.length && name) {
            books = await seriesBooksByName(name, { author });
        }

    }

    catch (error) {
        trouble = error;
    }

    const by = surname(author);

    const shared =
        (await sharedSeries(name)).filter((book) => !by || surname(book.author) === by);

    if (!books.length && !shared.length && trouble) {
        throw trouble;
    }

    return { books: withShared(books, shared), name };

}


// The catalogue's books with the shared ones folded in: a shared
// book takes an empty number, or fills in a known book's ISBN or
// cover; unnumbered shared books aren't guessed into place.
function withShared(books, shared) {

    const all = books.map((book) => ({ ...book }));

    shared.forEach((extra) => {

        if (extra.number === null) return;

        const same =
            all.find((book) => book.number === extra.number);

        if (!same) {
            all.push(extra);
            return;
        }

        if (simple(same.title) === simple(extra.title)) {
            same.isbn ??= extra.isbn;
            same.cover ??= extra.cover;
            same.coverLarge ??= extra.coverLarge;
        }

    });

    return all.sort((a, b) => a.number - b.number);

}
