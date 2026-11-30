/* =========================================================
   NOVELLOW
   SERIES (series.html)

   Every series in the library, its books in order, and where
   the reader is: the book open now, or the next one to read.

   The catalogue fills in the rest (js/books/series-lookup.js,
   Open Library): the books of a series the reader doesn't have
   yet, by title and cover, each a tap away from Add Book with
   everything filled in. "Find series for my books" looks up the
   series of books already on the shelves; the reader checks the
   list before anything is saved.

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
import { art, loader, emptyState, toast, toastError, withBusy } from "../core/ui.js?v=__VERSION__";
import { coverMarkup } from "../books/cover.js?v=__VERSION__";
import { openBookEditor } from "../books/book-editor.js?v=__VERSION__";
import { findSeries, seriesBooks, seriesBooksByName, simple } from "../books/series-lookup.js?v=__VERSION__";


const content =
    document.getElementById("pageContent");

const READ = ["finished"];

// Read, or set aside on purpose.
const DONE = ["finished", "dnf", "reference"];

const OPEN = ["reading", "paused"];

const STATUS_LABEL = {
    finished: "Read",
    reading: "Reading",
    paused: "Paused",
    want_to_read: "To read",
    dnf: "Didn't finish",
    reference: "Reference"
};

// What the catalogue says about each series (by its key below):
// "loading", "none", "error" (unreachable; asked again on the
// next visit), or { books: [...] }.
const catalogue =
    new Map();

// "Find series for my books": idle, checking, or its findings.
let finder = { state: "idle" };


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
    One series: its books in order, the catalogue's books the
    reader doesn't have, and the reader's place in it.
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
    const key = seriesKey(name);

    const authors =
        [...new Set(books.map((book) => (book.author || "").trim()).filter(Boolean))];

    // The catalogue's books this reader doesn't have: not the
    // same title, and not a number they already have.
    const known = catalogue.get(key);
    const ownedTitles = new Set(ordered.map((book) => simple(book.title)));
    const ownedNumbers = new Set(ordered.map(numberOf).filter((n) => n !== null));

    const unowned =
        known?.books
            ? known.books.filter((item) => !ownedTitles.has(simple(item.title)) && !ownedNumbers.has(item.number))
            : [];

    const read =
        ordered.filter((book) => READ.includes(book.status)).length;

    const open =
        ordered.filter((book) => OPEN.includes(book.status));

    const furthestOpen =
        open.reduce((max, book) => Math.max(max, numberOf(book) ?? -Infinity), -Infinity);

    // Earlier books still unread while a later one is open.
    const skipped =
        Number.isFinite(furthestOpen)
            ? ordered.filter((book) => numberOf(book) !== null && numberOf(book) < furthestOpen && !DONE.includes(book.status) && !OPEN.includes(book.status))
            : [];

    // Whole numbers missing between 1 and the last owned (the
    // catalogue's titles fill these in where it knows them).
    const numbers = [...ownedNumbers].sort((a, b) => a - b);
    const missing = [];
    if (numbers.length) {
        for (let n = 1; n <= Math.floor(numbers[numbers.length - 1]); n += 1) {
            if (!numbers.some((owned) => Math.floor(owned) === n) && !unowned.some((item) => Math.floor(item.number) === n)) {
                missing.push(n);
            }
        }
    }

    // Every place in the series not on the shelves, in order: the
    // catalogue's books and the plain gaps.
    const away =
        [...unowned.map((item) => ({ number: item.number, item })), ...missing.map((n) => ({ number: n, item: null }))]
            .sort((a, b) => a.number - b.number);

    const awayBefore = (n) => away.filter((slot) => slot.number < n);

    const missedBefore =
        Number.isFinite(furthestOpen) ? awayBefore(furthestOpen).filter((slot) => Number.isInteger(slot.number)) : [];

    // The first book, in order, not yet read, open or set aside.
    const next =
        ordered.find((book) => !DONE.includes(book.status) && !OPEN.includes(book.status));

    const nextNumber = next ? numberOf(next) : null;

    // The first place not on the shelves that comes before the
    // next owned book (or after everything read).
    const lastRead =
        ordered.filter((book) => DONE.includes(book.status) || OPEN.includes(book.status)).reduce((max, book) => Math.max(max, numberOf(book) ?? 0), 0);

    const awayNext =
        away.find((slot) => Number.isInteger(slot.number) && slot.number > (Number.isFinite(furthestOpen) ? furthestOpen : 0) && (nextNumber === null || slot.number < nextNumber) && (open.length || slot.number > lastRead || nextNumber !== null))
        || null;

    const total =
        ordered.length + away.length;

    const after =
        numbers.length ? Math.floor(Math.max(numbers[numbers.length - 1], ...away.map((slot) => slot.number))) + 1 : null;

    const state =
        open.length ? "reading"
            : read === ordered.length && !away.length ? "complete"
            : read > 0 ? "between"
            : "new";

    return { key, name, authors, ordered, read, open, next, skipped, away, missedBefore, awayNext, after, total, state, known };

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
   THE CATALOGUE
========================================================= */

const pause = (ms) =>
    new Promise((resolve) => setTimeout(resolve, ms));

// Asks the catalogue about each series in turn (one at a time,
// kindly), drawing the page again as each answer comes back.
let filling = false;
let fillAgain = false;

async function fillFromCatalogue() {

    // Already asking: look again for new series when done.
    if (filling) {
        fillAgain = true;
        return;
    }

    filling = true;

    try {

        // One series at a time, looking again each time, so a
        // series added meanwhile is asked about too.
        let series;

        while ((series = allSeries().find((item) => !catalogue.has(item.key)))) {

            catalogue.set(series.key, "loading");
            renderPage();

            try {

                // A book of theirs the catalogue can recognise: the
                // lowest-numbered one with an author first.
                const probe =
                    series.ordered.find((book) => book.author) || series.ordered[0];

                const found =
                    await findSeries({ title: probe.title, author: probe.author || "" });

                // Linked as a series in the catalogue, or only noted on
                // the editions (looked up by the name the catalogue
                // found, or else the name the reader typed).
                let books =
                    found?.key ? await seriesBooks(found.key, { author: probe.author || "" }) : [];

                if (!books.length) {
                    books = await seriesBooksByName(found?.name || series.name, { author: probe.author || "" });
                }

                catalogue.set(series.key, books.length ? { books, name: found?.name || series.name } : "none");

            }

            catch (error) {
                // Not asked again this visit, so a catalogue that's
                // down isn't asked over and over.
                console.error(error);
                catalogue.set(series.key, "error");
            }

            renderPage();

            await pause(250);

        }

    }

    finally {
        filling = false;
    }

    if (fillAgain) {
        fillAgain = false;
        fillFromCatalogue();
    }

}


// "Find series for my books": books with no series, looked up
// one by one.
async function findForMyBooks(button) {

    const unsorted =
        getBooks().filter((book) => !String(book.series || "").trim() && book.title && book.status !== "reference");

    if (!unsorted.length) {
        toast("Every book on your shelves already has a series (or none to find).");
        return;
    }

    const list = unsorted.slice(0, 80);

    finder = { state: "checking", done: 0, total: list.length, found: [], failed: 0 };
    renderPage();

    await withBusy(button, "Looking…", async () => {

        for (const book of list) {

            try {
                const found = await findSeries({ title: book.title, author: book.author || "" });
                if (found?.name) {
                    finder.found.push({ id: book.id, title: book.title, name: found.name, number: found.number });
                }
            }

            catch (error) {
                console.error(error);
                finder.failed += 1;
            }

            finder.done += 1;
            renderPage();

            await pause(300);

        }

    });

    finder = { state: "found", found: finder.found, total: list.length, failed: finder.failed };
    renderPage();

}


async function applyFound(form) {

    const chosen =
        [...form.querySelectorAll("input[name=found]:checked")].map((input) => finder.found[Number(input.value)]);

    if (!chosen.length) {
        finder = { state: "idle" };
        renderPage();
        return;
    }

    await withBusy(form.querySelector("[type=submit]"), "Saving…", async () => {

        let saved = 0;

        for (const item of chosen) {
            try {
                await updateBook(item.id, { series: item.name, series_number: item.number });
                saved += 1;
            }
            catch (error) {
                toastError(error);
            }
        }

        finder = { state: "idle" };

        toast(`${plural(saved, "book")} added to ${saved === 1 ? "its series" : "their series"}.`, { tone: "success" });

    });

    renderPage();

}


/* =========================================================
   DRAWING
========================================================= */

function bookTile(book, series) {

    const n = numberOf(book);

    const isNext =
        series.next?.id === book.id && !series.open.length && !series.awayNext;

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


// A place in the series not on the shelves: the catalogue's book
// (title and cover), or just its number.
function awayTile(slot, series) {

    const n = label(slot.number);
    const isNext = series.awayNext === slot;

    if (slot.item) {
        return html`
            <li class="series-book series-book--away ${isNext ? "is-next" : ""}">
                <button class="series-book__cover series-book__away" type="button" data-add-number="${slot.number}" aria-label="${slot.item.title}, book ${n}: not in your library. Add it.">
                    ${slot.item.cover ? html`<img src="${slot.item.cover}" alt="" loading="lazy">` : html`<span class="series-book__plus" aria-hidden="true">+</span>`}
                    <span class="series-book__number" aria-hidden="true">#${n}</span>
                    <span class="series-book__add" aria-hidden="true">+</span>
                </button>
                <span class="series-book__title">${slot.item.title}</span>
                <span class="series-book__state">${isNext ? "Up next · add" : "Not yours yet"}</span>
            </li>
        `;
    }

    return html`
        <li class="series-book series-book--missing ${isNext ? "is-next" : ""}">
            <button class="series-book__cover series-book__gap" type="button" data-add-number="${slot.number}" aria-label="Book ${n} isn't in your library. Add it.">
                <span class="series-book__plus" aria-hidden="true">+</span>
                <span class="series-book__number" aria-hidden="true">#${n}</span>
            </button>
            <span class="series-book__title">Not in your library</span>
            <span class="series-book__state">Add book ${n}</span>
        </li>
    `;

}


function shelfRow(series) {

    const items = [];
    const away = [...series.away];

    series.ordered.forEach((book) => {
        const n = numberOf(book);
        while (away.length && n !== null && away[0].number < n) items.push(awayTile(away.shift(), series));
        items.push(bookTile(book, series));
    });

    away.forEach((slot) => items.push(awayTile(slot, series)));

    return items;

}


const slotName = (slot) =>
    slot.item ? `book ${label(slot.number)}, ${slot.item.title}` : `book ${label(slot.number)}`;

const joinNames = (names) =>
    names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;


// "Where am I?" in one line, with the one thing to do.
function placeLine(series) {

    if (series.open.length) {

        const book = series.open[0];
        const n = numberOf(book);

        const warnings = [];
        if (series.skipped.length) warnings.push(`you haven't read ${joinNames(series.skipped.map((item) => `#${label(numberOf(item))} ${item.title}`))} yet`);
        if (series.missedBefore.length) warnings.push(`${joinNames(series.missedBefore.map(slotName))} ${series.missedBefore.length === 1 ? "isn't" : "aren't"} in your library`);

        return html`
            <div class="series-place series-place--reading">
                <p><strong>You're on ${n !== null ? `book ${label(n)}` : "a book"}:</strong> ${book.title}${book.status === "paused" ? " (paused)" : ""}.</p>
                <a class="button button--brass button--small" href="journal.html?book=${book.id}">${art("ui-open-book")} Open journal</a>
            </div>
            ${warnings.length ? html`
                <p class="series-warning" role="note">
                    <strong>Check your place:</strong> ${warnings.join("; ")}. ${series.skipped.length + series.missedBefore.length === 1 ? "It comes" : "They come"} before this one.
                </p>
            ` : ""}
        `;

    }

    if (series.awayNext) {
        return html`
            <div class="series-place series-place--gap">
                <p><strong>Read ${slotName(series.awayNext)} next.</strong> It isn't in your library yet.</p>
                <button class="button button--brass button--small" type="button" data-add-number="${series.awayNext.number}">Add it</button>
            </div>
        `;
    }

    if (series.state === "complete") {
        return html`<div class="series-place series-place--done"><p><strong>All caught up.</strong> ${series.known?.books ? "You've read every book in this series." : `You've read ${series.read === 1 ? "the one book" : `all ${series.read} books`} you have in this series.`}</p>${!series.known?.books && series.after ? html`<button class="button button--ghost button--small" type="button" data-add-number="${series.after}">Add book ${series.after}</button>` : ""}</div>`;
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

    // Everything they have is read, but earlier books are missing.
    if (series.away.length) {
        const numbers = series.away.map((slot) => label(slot.number));
        return html`<div class="series-place series-place--gap"><p><strong>You've read every book you have here.</strong> ${numbers.length === 1 ? `Book ${numbers[0]} isn't` : `Books ${joinNames(numbers)} aren't`} in your library.</p></div>`;
    }

    return html`<div class="series-place"><p>Nothing left unread here.</p></div>`;

}


function seriesCard(series) {

    const percent =
        series.total ? Math.round((series.read / series.total) * 100) : 0;

    const source =
        series.known === "loading" ? html`<p class="series-card__source">Checking the catalogue for the rest of this series…</p>`
            : series.known?.books ? html`<p class="series-card__source">${plural(series.known.books.length, "book")} in this series, from Open Library. Something missing or out of order? You can always fix a book's number by editing it.</p>`
            : series.known === "error" ? html`<p class="series-card__source">The catalogue couldn't be reached, so only your own books show. It'll try again next time.</p>`
            : "";

    return html`
        <article class="series-card paper" data-series="${series.key}">

            <header class="series-card__head">
                <div>
                    <h2 class="series-card__title">${series.name}</h2>
                    ${series.authors.length ? html`<p class="series-card__author">by ${series.authors.join(", ")}</p>` : ""}
                </div>
                <div class="series-card__count">
                    <strong>${series.read} of ${series.total}</strong>
                    <span>read</span>
                </div>
            </header>

            <div class="progress-ribbon series-card__ribbon" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}" aria-label="${series.name}: ${series.read} of ${series.total} read">
                <span style="width: ${percent}%"></span>
            </div>

            ${placeLine(series)}

            <ol class="series-books">${shelfRow(series)}</ol>

            ${source}

        </article>
    `;

}


function finderPanel() {

    if (finder.state === "checking") {
        return html`
            <section class="series-finder paper" aria-live="polite">
                <p><strong>Looking up your books…</strong> ${finder.done} of ${finder.total} checked${finder.found.length ? `, ${plural(finder.found.length, "series match", "series matches")} so far` : ""}.</p>
            </section>
        `;
    }

    if (finder.state === "found") {

        const unreached =
            finder.failed ? html`<p class="series-finder__note">The catalogue couldn't be reached for ${plural(finder.failed, "book")}. Try again in a little while.</p>` : "";

        if (!finder.found.length) {
            return html`
                <section class="series-finder paper">
                    ${finder.failed === finder.total
                        ? html`<p>The catalogue couldn't be reached just now. Try again in a little while.</p>`
                        : html`<p>The catalogue didn't find a series for any of the ${plural(finder.total - finder.failed, "book")} it checked. You can always add one by hand: open the book and choose Edit.</p>${unreached}`}
                    <button class="text-button" type="button" data-finder-close>Close</button>
                </section>
            `;
        }

        return html`
            <form class="series-finder paper" data-finder>
                <h2 class="series-finder__title">Series found for ${plural(finder.found.length, "book")}</h2>
                <p class="series-finder__note">Untick any that look wrong. Nothing changes until you save.</p>
                ${unreached}
                <ul class="series-finder__list">
                    ${finder.found.map((item, index) => html`
                        <li>
                            <label>
                                <input type="checkbox" name="found" value="${index}" checked>
                                <span><strong>${item.title}</strong> <span class="series-finder__arrow" aria-hidden="true">→</span> ${item.name}${item.number !== null ? `, book ${label(item.number)}` : ""}</span>
                            </label>
                        </li>
                    `)}
                </ul>
                <div class="series-finder__actions">
                    <button class="button button--brass" type="submit">Save these series</button>
                    <button class="button button--ghost" type="button" data-finder-close>Not now</button>
                </div>
            </form>
        `;

    }

    return "";

}


function renderPage() {

    const list =
        allSeries();

    const withoutNumber =
        getBooks().filter((book) => String(book.series || "").trim() && numberOf(book) === null).length;

    const unsorted =
        getBooks().filter((book) => !String(book.series || "").trim() && book.title && book.status !== "reference").length;

    const groups = [
        ["Reading now", list.filter((s) => s.state === "reading")],
        ["Between books", list.filter((s) => s.state === "between")],
        ["Not started", list.filter((s) => s.state === "new")],
        ["All caught up", list.filter((s) => s.state === "complete")]
    ];

    render(content, html`

        <div class="page-heading">
            <div>
                <h1 class="page-heading__title">Series</h1>
                <p class="page-heading__subtitle">
                    ${list.length ? `${plural(list.length, "series", "series")} on your shelves, each in order, with your place in it.` : "Keep your place in every series you read."}
                </p>
            </div>
            ${unsorted && finder.state === "idle" ? html`
                <button class="button button--brass" type="button" data-find-mine>Find series for my books</button>
            ` : ""}
        </div>

        ${finderPanel()}

        ${list.length ? html`
            ${groups.map(([title, items]) => items.length ? html`
                <h2 class="section-title section-title--light series-section">${title}</h2>
                <div class="series-list">${items.map(seriesCard)}</div>
            ` : "")}
            ${withoutNumber ? html`<p class="series-tip">${plural(withoutNumber, "book has", "books have")} a series but no number, so ${withoutNumber === 1 ? "it shows" : "they show"} with a “?” at the end. Open the book and set its <strong>Number in series</strong> to put it in order.</p>` : ""}
        ` : finder.state === "idle" ? emptyState({
            symbol: "art-series",
            title: "No series yet.",
            text: unsorted
                ? "Tap Find series for my books and Novellow will look up which of your books belong to a series. You can also add a series to any book: open it, choose Edit, and fill in Series and Number in series."
                : "Add a book from Discover or by its barcode and its series fills in by itself. Or open any book, choose Edit, and fill in Series and Number in series.",
            actionLabel: "Go to My Books",
            href: "library.html"
        }) : ""}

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

    const number =
        Number(button.dataset.addNumber);

    const item =
        series.away.find((slot) => slot.number === number)?.item || null;

    try {
        await openBookEditor({
            prefill: {
                title: item?.title || "",
                author: item?.author || series.authors[0] || "",
                series: series.name,
                series_number: number,
                publication_year: item?.year || null,
                isbn: item?.isbn || null
            },
            coverUrl: item?.coverLarge || null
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
    fillFromCatalogue();

    events.addEventListener("library-changed", async () => {
        await coverUrls(getBooks().map((book) => book.cover_path));
        renderPage();
        fillFromCatalogue();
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
            return;
        }

        const mine = event.target.closest("[data-find-mine]");
        if (mine) {
            findForMyBooks(mine);
            return;
        }

        if (event.target.closest("[data-finder-close]")) {
            finder = { state: "idle" };
            renderPage();
        }

    });

    content.addEventListener("submit", (event) => {
        const form = event.target.closest("[data-finder]");
        if (form) {
            event.preventDefault();
            applyFound(form);
        }
    });

}


start().catch((error) => console.error(error));
