/* =========================================================
   NOVELLOW
   SERIES (series.html)

   Every series in the library, its books in order, and where
   the reader is: the book open now, or the next one to read.
   It flags a book skipped on the way, and a number that isn't
   in the library yet (with a button to add it).

   A book belongs to a series through its own Series and Number
   in series (the book editor); nothing else is stored.
========================================================= */

import { startApp } from "../shell/app-shell.js?v=__VERSION__";

import {
    loadLibrary,
    getBooks,
    getBook,
    updateBook,
    events
} from "../core/store.js?v=__VERSION__";

import { coverUrls } from "../core/covers.js?v=__VERSION__";
import { html, render, todayIso, plural } from "../core/helpers.js?v=__VERSION__";
import { art, loader, emptyState, toast, toastError } from "../core/ui.js?v=__VERSION__";
import { coverMarkup } from "../books/cover.js?v=__VERSION__";
import { openBookEditor } from "../books/book-editor.js?v=__VERSION__";


const content =
    document.getElementById("pageContent");

const READ = ["finished"];

// Statuses that count as "dealt with" when finding the next book:
// read, or set aside on purpose.
const DONE = ["finished", "dnf", "reference"];

const STATUS_LABEL = {
    finished: "Read",
    reading: "Reading",
    paused: "Paused",
    want_to_read: "To read",
    dnf: "Didn't finish",
    reference: "Reference"
};


// The same series however it was typed ("The Wheel of Time",
// "wheel of time ").
function seriesKey(name) {
    return String(name || "").trim().toLowerCase().replace(/^the\s+/, "").replace(/\s+/g, " ");
}

const numberOf = (book) =>
    book.series_number === null || book.series_number === undefined || book.series_number === "" ? null : Number(book.series_number);

const label = (n) =>
    Number.isInteger(n) ? String(n) : String(n).replace(/\.0+$/, "");


/*
    One series: its books in order, and the reader's place in it.
*/
function describe(books) {

    const ordered =
        [...books].sort((a, b) => {
            const na = numberOf(a), nb = numberOf(b);
            if (na === null && nb === null) return a.title.localeCompare(b.title);
            if (na === null) return 1;
            if (nb === null) return -1;
            return na - nb || a.title.localeCompare(b.title);
        });

    // The name as most often written.
    const names = {};
    books.forEach((book) => { const n = book.series.trim(); names[n] = (names[n] || 0) + 1; });
    const name = Object.entries(names).sort((a, b) => b[1] - a[1])[0][0];

    const authors =
        [...new Set(books.map((book) => (book.author || "").trim()).filter(Boolean))];

    const read =
        ordered.filter((book) => READ.includes(book.status)).length;

    const open =
        ordered.filter((book) => book.status === "reading" || book.status === "paused");

    // The first book, in order, not yet read or set aside.
    const next =
        ordered.find((book) => !DONE.includes(book.status) && book.status !== "reading" && book.status !== "paused");

    // Earlier books still unread while a later one is open: skipped.
    const furthestOpen =
        open.reduce((max, book) => Math.max(max, numberOf(book) ?? -Infinity), -Infinity);

    const skipped =
        Number.isFinite(furthestOpen)
            ? ordered.filter((book) => numberOf(book) !== null && numberOf(book) < furthestOpen && !DONE.includes(book.status) && book.status !== "reading" && book.status !== "paused")
            : [];

    // Whole numbers missing between the first and the last owned.
    const numbers =
        ordered.map(numberOf).filter((n) => n !== null);

    const missing = [];

    if (numbers.length) {
        const first = Math.min(1, Math.floor(numbers[0]));
        const last = Math.floor(numbers[numbers.length - 1]);
        for (let n = Math.max(1, first); n <= last; n += 1) {
            if (!numbers.some((owned) => Math.floor(owned) === n)) {
                missing.push(n);
            }
        }
    }

    // The next number after the highest owned, for "Add the next book".
    const after =
        numbers.length ? Math.floor(numbers[numbers.length - 1]) + 1 : null;

    // The book to read next, or the number to get first if a gap
    // comes before it.
    const nextNumber =
        next ? numberOf(next) : null;

    const gapFirst =
        missing.find((n) => nextNumber === null || n < nextNumber) ?? null;

    const state =
        open.length ? "reading"
            : read === ordered.length && !missing.length ? "complete"
            : read > 0 ? "between"
            : "new";

    // Numbers not in the library that come before the open book.
    const missedGaps =
        Number.isFinite(furthestOpen) ? missing.filter((n) => n < furthestOpen) : [];

    return { key: seriesKey(name), name, authors, ordered, read, open, next, skipped, missing, missedGaps, after, gapFirst, state };

}


function allSeries() {

    const groups =
        new Map();

    getBooks()
        .filter((book) => String(book.series || "").trim())
        .forEach((book) => {
            const key = seriesKey(book.series);
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(book);
        });

    const order = { reading: 0, between: 1, new: 2, complete: 3 };

    return [...groups.values()]
        .map(describe)
        .sort((a, b) => order[a.state] - order[b.state] || a.name.localeCompare(b.name));

}


/* =========================================================
   DRAWING
========================================================= */

function bookTile(book, series) {

    const n = numberOf(book);

    const isNext =
        series.next?.id === book.id && !series.open.length;

    const isSkipped =
        series.skipped.some((item) => item.id === book.id);

    return html`
        <li class="series-book series-book--${book.status} ${isNext ? "is-next" : ""} ${isSkipped ? "is-skipped" : ""}">
            <a class="series-book__cover" href="journal.html?book=${book.id}" aria-label="${book.title}${n !== null ? `, book ${label(n)}` : ""}: ${STATUS_LABEL[book.status] || ""}">
                ${coverMarkup(book, { size: "small" })}
                <span class="series-book__number" aria-hidden="true">${n !== null ? `#${label(n)}` : "?"}</span>
                <span class="series-book__status" aria-hidden="true">${book.status === "finished" ? "✓" : book.status === "reading" ? art("ui-open-book") : ""}</span>
            </a>
            <span class="series-book__title">${book.title}</span>
            <span class="series-book__state">${isNext ? "Up next" : isSkipped ? "Skipped" : STATUS_LABEL[book.status] || ""}</span>
        </li>
    `;

}


function gapTile(n) {
    return html`
        <li class="series-book series-book--missing">
            <button class="series-book__cover series-book__gap" type="button" data-add-number="${n}" aria-label="Book ${n} isn't in your library. Add it.">
                <span class="series-book__plus" aria-hidden="true">+</span>
                <span class="series-book__number" aria-hidden="true">#${n}</span>
            </button>
            <span class="series-book__title">Not in your library</span>
            <span class="series-book__state">Add book ${n}</span>
        </li>
    `;
}


// The series' books and its gaps, in order.
function shelfRow(series) {

    const items = [];
    const gaps = [...series.missing];

    series.ordered.forEach((book) => {
        const n = numberOf(book);
        while (gaps.length && n !== null && gaps[0] < n) items.push(gapTile(gaps.shift()));
        items.push(bookTile(book, series));
    });

    gaps.forEach((n) => items.push(gapTile(n)));

    return items;

}


// "Where am I?" in one line, with the one thing to do.
function placeLine(series) {

    if (series.open.length) {

        const book = series.open[0];
        const n = numberOf(book);

        return html`
            <div class="series-place series-place--reading">
                <p><strong>You're on ${n !== null ? `book ${label(n)}` : "a book"}:</strong> ${book.title}${book.status === "paused" ? " (paused)" : ""}.</p>
                <a class="button button--brass button--small" href="journal.html?book=${book.id}">${art("ui-open-book")} Open journal</a>
            </div>
            ${series.skipped.length || series.missedGaps.length ? html`
                <p class="series-warning" role="note">
                    <strong>Check your place:</strong>
                    ${series.skipped.length ? html`you haven't read ${series.skipped.map((item) => `#${label(numberOf(item))} ${item.title}`).join(", ")} yet.` : ""}
                    ${series.missedGaps.length ? html`${series.missedGaps.length === 1 ? `Book ${series.missedGaps[0]} isn't` : `Books ${series.missedGaps.join(", ").replace(/, (\d+)$/, " and $1")} aren't`} in your library.` : ""}
                    ${series.skipped.length + series.missedGaps.length === 1 ? "It comes" : "They come"} before this one.
                </p>
            ` : ""}
        `;

    }

    if (series.state === "complete") {
        return html`<div class="series-place series-place--done"><p><strong>All caught up.</strong> You've read ${series.read === 1 ? "the one book" : `all ${series.read} books`} you have in this series.</p>${series.after ? html`<button class="button button--ghost button--small" type="button" data-add-number="${series.after}">Add book ${series.after}</button>` : ""}</div>`;
    }

    if (series.gapFirst !== null) {
        return html`
            <div class="series-place series-place--gap">
                <p><strong>Read book ${series.gapFirst} next.</strong> It isn't in your library yet.</p>
                <button class="button button--brass button--small" type="button" data-add-number="${series.gapFirst}">Add book ${series.gapFirst}</button>
            </div>
        `;
    }

    if (series.next) {
        const n = numberOf(series.next);
        return html`
            <div class="series-place">
                <p><strong>Up next${n !== null ? `: book ${label(n)}` : ""}</strong>, ${series.next.title}.</p>
                <button class="button button--brass button--small" type="button" data-start="${series.next.id}">Start reading</button>
            </div>
        `;
    }

    return html`<div class="series-place"><p>Nothing left unread here.</p></div>`;

}


function seriesCard(series) {

    const total =
        series.ordered.length + series.missing.length;

    const percent =
        total ? Math.round((series.read / total) * 100) : 0;

    return html`
        <article class="series-card paper" data-series="${series.key}">

            <header class="series-card__head">
                <div>
                    <h2 class="series-card__title">${series.name}</h2>
                    ${series.authors.length ? html`<p class="series-card__author">by ${series.authors.join(", ")}</p>` : ""}
                </div>
                <div class="series-card__count">
                    <strong>${series.read} of ${total}</strong>
                    <span>read</span>
                </div>
            </header>

            <div class="progress-ribbon series-card__ribbon" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}" aria-label="${series.name}: ${series.read} of ${total} read">
                <span style="width: ${percent}%"></span>
            </div>

            ${placeLine(series)}

            <ol class="series-books">${shelfRow(series)}</ol>

        </article>
    `;

}


function renderPage() {

    const list =
        allSeries();

    const withoutNumber =
        getBooks().filter((book) => String(book.series || "").trim() && numberOf(book) === null).length;

    const reading = list.filter((s) => s.state === "reading");
    const between = list.filter((s) => s.state === "between");
    const fresh = list.filter((s) => s.state === "new");
    const done = list.filter((s) => s.state === "complete");

    const section = (title, items) => items.length ? html`
        <h2 class="section-title section-title--light series-section">${title}</h2>
        <div class="series-list">${items.map(seriesCard)}</div>
    ` : "";

    render(content, html`

        <div class="page-heading">
            <div>
                <h1 class="page-heading__title">Series</h1>
                <p class="page-heading__subtitle">
                    ${list.length ? `${plural(list.length, "series", "series")} on your shelves, each in order, with your place in it.` : "Keep your place in every series you read."}
                </p>
            </div>
        </div>

        ${list.length ? html`
            ${section("Reading now", reading)}
            ${section("Between books", between)}
            ${section("Not started", fresh)}
            ${section("All caught up", done)}
            ${withoutNumber ? html`<p class="series-tip">${plural(withoutNumber, "book has", "books have")} a series but no number, so ${withoutNumber === 1 ? "it shows" : "they show"} with a “?” at the end. Open the book and set its <strong>Number in series</strong> to put it in order.</p>` : ""}
        ` : emptyState({
            symbol: "art-series",
            title: "No series yet.",
            text: "Open any book, choose Edit, and fill in Series and Number in series. Every book in the same series gathers here, in order, so you always know which one comes next.",
            actionLabel: "Go to My Books",
            href: "library.html"
        })}

    `);

}


/* =========================================================
   ACTIONS
========================================================= */

function seriesFor(element) {
    const key = element.closest("[data-series]")?.dataset.series;
    return allSeries().find((series) => series.key === key);
}


async function addNumber(button) {

    const series =
        seriesFor(button);

    if (!series) {
        return;
    }

    try {
        await openBookEditor({
            prefill: {
                series: series.name,
                series_number: Number(button.dataset.addNumber),
                author: series.authors[0] || ""
            }
        });
    }

    catch (error) {
        toastError(error);
    }

}


async function startReading(bookId) {

    const book =
        getBook(bookId);

    try {

        await updateBook(book.id, {
            status: "reading",
            date_started: book.date_started || todayIso()
        });

        toast(`“${book.title}” is open on your reading table.`, { tone: "success" });

    }

    catch (error) {
        toastError(error);
    }

}


/* =========================================================
   START
========================================================= */

async function start() {

    await startApp({ page: "series", eyebrow: "Series" });

    render(content, loader("Putting your series in order…"));

    try {
        await loadLibrary();
        await coverUrls(getBooks().map((book) => book.cover_path));
    }

    catch (error) {
        toastError(error);
        return;
    }

    renderPage();

    events.addEventListener("library-changed", async () => {
        await coverUrls(getBooks().map((book) => book.cover_path));
        renderPage();
    });

    content.addEventListener("click", (event) => {

        const add = event.target.closest("[data-add-number]");
        if (add) {
            addNumber(add);
            return;
        }

        const begin = event.target.closest("[data-start]");
        if (begin) {
            startReading(begin.dataset.start);
        }

    });

}


start().catch((error) => console.error(error));
