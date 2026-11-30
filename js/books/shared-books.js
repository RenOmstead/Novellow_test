/* =========================================================
   NOVELLOW
   BOOKS SHARED BY READERS

   When a reader adds a book they can share its public details
   (title, author, series and number, year, pages, genre, a
   catalogue cover) so other readers find it in Discover and in
   their series. Never who shared it, nothing of their own.

   The database (sql/shared-books.sql) does the checking: a real
   ISBN, no banned words, a daily limit, and nothing shows until
   the Novellow account approves it or two readers share the
   same ISBN. The ISBN check here only saves a wasted trip.

   Covers the Novellow account uploads (its "Books needing
   covers" list) live in the public shared-covers bucket.
========================================================= */

import { supabase } from "../core/supabase.js?v=__VERSION__";
import { NovellowError } from "../core/errors.js?v=__VERSION__";
import { prepareCover } from "../core/covers.js?v=__VERSION__";
import { SHARED_COVER_BUCKET, COVER_MAX_UPLOAD_BYTES } from "../config.js?v=__VERSION__";


/* =========================================================
   ISBNS
========================================================= */

/*
    The ISBN as 13 digits, or null if it isn't a real one.
    Hyphens and spaces don't matter; an ISBN-10 is converted;
    the check digit must be right.
*/
export function isbn13(text) {

    let digits =
        String(text ?? "").toUpperCase().replace(/[^0-9X]/g, "");

    const check13 = (twelve) => {
        const total = [...twelve].reduce((sum, digit, index) => sum + Number(digit) * (index % 2 ? 3 : 1), 0);
        return String((10 - (total % 10)) % 10);
    };

    if (/^\d{9}[\dX]$/.test(digits)) {

        const total =
            [...digits].reduce((sum, digit, index) => sum + (10 - index) * (digit === "X" ? 10 : Number(digit)), 0);

        if (total % 11 !== 0) {
            return null;
        }

        digits = `978${digits.slice(0, 9)}`;

        return digits + check13(digits);

    }

    if (/^97[89]\d{10}$/.test(digits) && check13(digits.slice(0, 12)) === digits[12]) {
        return digits;
    }

    return null;

}


/* =========================================================
   READERS
========================================================= */

// The public link to a cover the Novellow account uploaded.
function uploadedCover(path) {
    return path ? supabase.storage.from(SHARED_COVER_BUCKET).getPublicUrl(path).data.publicUrl : null;
}

function coverOf(row) {
    return uploadedCover(row.cover_path) || row.cover_url || null;
}


/*
    Shares a book's public details. Resolves with "public" (other
    readers can find it now) or "pending" (waiting for approval).
*/
export async function shareBook(book, { coverUrl = null } = {}) {

    const isbn =
        isbn13(book.isbn);

    if (!isbn) {
        throw new NovellowError("To share a book, give its ISBN (the 10 or 13 digit number on the back or by the barcode).");
    }

    const cover =
        /^https:\/\/(covers\.openlibrary\.org|books\.google(usercontent)?\.com)\//.test(coverUrl || "") ? coverUrl : null;

    const { data, error } =
        await supabase.rpc("share_book", {
            p_isbn: isbn,
            p_title: book.title,
            p_author: book.author,
            p_series: book.series || null,
            p_series_number: book.series ? book.series_number ?? null : null,
            p_publication_year: book.publication_year ?? null,
            p_page_count: book.page_count ?? null,
            p_genre: book.genre || null,
            p_cover_url: cover
        });

    if (error) {
        throw error.code === "P0001" ? new NovellowError(error.message) : error;
    }

    return data;

}


// A shared book as a catalogue result (see catalogue.js).
function asResult(row) {

    const cover = coverOf(row);

    return {
        key: `shared:${row.id}`,
        sharedId: row.id,
        source: "Added by readers",
        title: row.title,
        author: row.author,
        year: row.publication_year,
        pages: row.page_count,
        isbn: row.isbn,
        genre: row.genre,
        series: row.series,
        seriesNumber: row.series_number === null ? null : Number(row.series_number),
        cover,
        coverLarge: cover
    };

}


/*
    Shared books matching a title, author, series or ISBN, as
    catalogue results. [] if there are none, or if this site's
    database doesn't have shared books yet.
*/
export async function searchShared(term) {

    const text =
        String(term || "").trim();

    if (!text) {
        return [];
    }

    const { data, error } =
        await supabase.rpc("search_shared_books", { p_term: text });

    if (error) {
        console.warn("Shared books couldn't be searched.", error.message);
        return [];
    }

    return (data || []).map(asResult);

}


/*
    A series' shared books, in order, shaped like the series
    lookup's books: { number, title, author, year, isbn, cover }.
*/
export async function sharedSeries(name) {

    if (!String(name || "").trim()) {
        return [];
    }

    const { data, error } =
        await supabase.rpc("shared_series", { p_series: name });

    if (error) {
        console.warn("Shared series couldn't be read.", error.message);
        return [];
    }

    return (data || []).map((row) => ({
        number: row.series_number === null ? null : Number(row.series_number),
        title: row.title,
        author: row.author,
        year: row.publication_year,
        isbn: row.isbn,
        series: row.series,
        cover: coverOf(row),
        coverLarge: coverOf(row),
        shared: true
    }));

}


export async function reportShared(id, reason = null) {

    const { error } =
        await supabase.rpc("report_shared_book", { p_book: id, p_reason: reason });

    if (error) {
        throw error.code === "P0001" ? new NovellowError(error.message) : error;
    }

}


/* =========================================================
   THE NOVELLOW ACCOUNT
========================================================= */

async function teamCall(name, args) {

    const { data, error } =
        await supabase.rpc(name, args);

    if (error) {
        throw error.code === "P0001" ? new NovellowError(error.message) : error;
    }

    return data;

}

// New shared books, and ones readers reported.
export const sharedToReview = () =>
    teamCall("shared_books_to_review");

export const setSharedStatus = (id, status) =>
    teamCall("set_shared_book_status", { p_book: id, p_status: status });

// Shared books with no cover yet: the covers to-do list.
export const sharedNeedingCovers = () =>
    teamCall("shared_books_needing_covers");


/*
    Uploads a cover for a shared book and saves it on the book.
*/
export async function uploadSharedCover(bookId, file) {

    const blob =
        await prepareCover(file);

    if (blob.size > COVER_MAX_UPLOAD_BYTES) {
        throw new NovellowError("That image is too large even after resizing. Choose a smaller one.");
    }

    const path =
        `${bookId}/${crypto.randomUUID()}.${blob.type === "image/webp" ? "webp" : "jpg"}`;

    const { error } =
        await supabase.storage.from(SHARED_COVER_BUCKET).upload(path, blob, {
            contentType: blob.type,
            cacheControl: "31536000",
            upsert: false
        });

    if (error) {
        throw error;
    }

    await teamCall("set_shared_book_cover", { p_book: bookId, p_path: path });

    return uploadedCover(path);

}
