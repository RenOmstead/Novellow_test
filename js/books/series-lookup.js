/* =========================================================
   NOVELLOW
   LOOKING UP A SERIES

   Asks Open Library (the Internet Archive's free catalogue)
   which series a book belongs to, and every book in that
   series in order. Nothing is stored: answers are kept for
   this visit only (memory and this tab's session), so the
   catalogue isn't asked twice.

     findSeries({ title, author })
       → { key, name, number } or null
     seriesBooks(key, { author })
       → [{ number, title, author, year, cover, coverLarge, isbn }]
========================================================= */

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


/*
    Which series a book is in, and its number. Only a match on
    the title (and the author, when there is one) counts.
*/
export async function findSeries({ title, author }) {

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

    if (!doc) return remember(id, null);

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
