/* =========================================================
   NOVELLOW
   BOOK EDITOR

   The Add / Edit Book drawer. Fields are grouped the way a
   reader thinks about a book, and a live spine and cover
   preview updates as the design changes.
========================================================= */

import {
    loadLibrary,
    getShelves,
    getBooks,
    getBook,
    createShelf,
    createBook,
    updateBook,
    deleteBook,
    currentUserId
} from "../core/store.js?v=__VERSION__";

import { uploadCover, removeCover, coverUrls, checkCoverFile } from "../core/covers.js?v=__VERSION__";
import { html, raw, render, textOrNull, intOrNull, numberOrNull, todayIso } from "../core/helpers.js?v=__VERSION__";
import { friendlyDataError, NovellowError } from "../core/errors.js?v=__VERSION__";
import { art, toast, confirmDialog, withBusy } from "../core/ui.js?v=__VERSION__";
import { ratingMarkup, wireRatings } from "../core/rating.js?v=__VERSION__";
import { READING_STATUSES } from "../config.js?v=__VERSION__";
import { spineMarkup, fitSpineTitles, motif } from "./spine.js?v=__VERSION__";
import { fontPickerMarkup } from "./font-picker.js?v=__VERSION__";
import { coverMarkup } from "./cover.js?v=__VERSION__";
import { findSeries } from "./series-lookup.js?v=__VERSION__";
import { isbn13, shareBook } from "./shared-books.js?v=__VERSION__";

import {
    SPINE_STYLES,
    TITLE_PANELS,
    ORNAMENTS,
    HEIGHTS,
    THICKNESS,
    FONT_SIZES,
    FONT_WEIGHTS,
    LETTER_SPACING,
    TEXT_CASES,
    FONT_STYLES,
    ALIGNMENTS,
    PALETTE,
    SPINE_ART,
    SPINE_PAINTED,
    normalizeSpine,
    surpriseSpine
} from "./spine-options.js?v=__VERSION__";


const NEW_SHELF = "__new__";


/* =========================================================
   FIELD HELPERS
========================================================= */

function options(list, selected, value = "id") {

    return list.map((item) => html`
        <option value="${item[value]}" ${item[value] === selected ? html`selected` : ""}>${item.label}</option>
    `);

}


function field(label, control, hint = "") {

    return html`
        <label class="field">
            <span class="field__label">${label}</span>
            ${control}
            ${hint ? html`<span class="field__hint">${hint}</span>` : ""}
        </label>
    `;

}


function input(name, value, attributes = "") {

    return html`<input class="field__input" name="${name}" value="${value ?? ""}" ${raw(attributes)}>`;

}


// A date, with quick Today and Clear buttons (easier than the
// phone's date wheel for the usual cases).
function dateField(label, name, value) {

    return html`
        <div class="field">
            <label class="field__label" for="bookDate-${name}">${label}</label>
            <input class="field__input" type="date" id="bookDate-${name}" name="${name}" value="${value ?? ""}">
            <span class="date-quick">
                <button class="text-button" type="button" data-date-today="${name}">Today</button>
                <button class="text-button" type="button" data-date-clear="${name}">Clear</button>
            </span>
        </div>
    `;

}


function select(name, list, selected, extra = "") {

    return html`
        <select class="field__input" name="${name}">
            ${options(list, selected)}
            ${extra}
        </select>
    `;

}


function colorField(label, name, value) {

    return html`
        <label class="field field--color">
            <span class="field__label">${label}</span>
            <span class="color-input">
                <input type="color" name="${name}" value="${value}">
                <span class="color-input__value" data-color-value="${name}">${value}</span>
            </span>
        </label>
    `;

}


/* =========================================================
   OPEN
========================================================= */

/*
    openBookEditor({ bookId, shelfId, prefill, coverUrl })
      prefill   starting values for a new book (from Discover)
      coverUrl  an image to fetch and use as the new book's cover
    Resolves with the saved book, or null if closed.
*/

export async function openBookEditor({ bookId = null, shelfId = null, prefill = null, coverUrl = null } = {}) {

    await loadLibrary();

    const existing =
        bookId ? getBook(bookId) : null;

    if (bookId && !existing) {
        throw new NovellowError("That book couldn't be found in your library.");
    }

    const shelves =
        getShelves();

    const book =
        existing
            ? { ...existing }
            : {
                title: "",
                status: "want_to_read",
                shelf_id: shelfId || shelves[0]?.id || NEW_SHELF,
                current_page: 0,
                times_read: 0,
                ...(prefill || {}),
                spine: surpriseSpine(prefill?.title || String(Date.now()))
            };

    if (existing?.cover_path) {
        await coverUrls([existing.cover_path]);
    }

    // A cover offered by Discover is downloaded now so it can be
    // previewed and uploaded like any chosen file.
    let offeredCover = null;

    if (coverUrl && !existing) {

        try {

            const response =
                await fetch(coverUrl);

            const blob =
                await response.blob();

            if (response.ok && blob.size > 1000 && blob.type.startsWith("image/")) {
                offeredCover = new File([blob], "cover.jpg", { type: blob.type });
            }

        }

        catch (error) {
            console.error("The suggested cover couldn't be fetched.", error);
        }

    }

    return new Promise((resolve) => {

        const dialog =
            document.createElement("dialog");

        dialog.className =
            "parchment-dialog book-editor";

        dialog.setAttribute("aria-labelledby", "bookEditorTitle");

        document.body.appendChild(dialog);

        let result = null;

        // A scanned book reopens the editor filled in; whoever
        // opened this one gets that editor's result instead.
        let handoff = null;

        render(dialog, editorMarkup(book, shelves, Boolean(existing)));

        const form =
            dialog.querySelector("form");

        // A catalogue cover can go with the book if it's shared.
        if (coverUrl && !existing) {
            form.dataset.catalogueCover = coverUrl;
        }

        wireRatings(form);
        fitSpineTitles(form.querySelector("[data-spine-preview]"));
        wireEditor(dialog, form, book, existing, (saved) => {
            result = saved;
        }, offeredCover);

        form.querySelector("[data-scan]")?.addEventListener("click", async (event) => {

            const button =
                event.currentTarget;

            try {

                const { scanIsbn, lookupIsbn } =
                    await import("./isbn-scanner.js?v=__VERSION__");

                const isbn =
                    await scanIsbn();

                if (!isbn) {
                    return;
                }

                let found = null;

                await withBusy(button, "Looking it up…", async () => {

                    try {
                        found = await lookupIsbn(isbn);
                    }

                    catch (error) {
                        console.error(error);
                    }

                });

                if (!found) {

                    form.elements.isbn.value = isbn;
                    form.dataset.dirty = "true";

                    toast("That book isn't in the catalogues yet, so its ISBN is filled in and the rest is up to you.", { timeout: 6000 });

                    form.elements.title.focus();

                    return;

                }

                if (form.dataset.dirty === "true") {

                    const replace =
                        await confirmDialog({
                            title: `Fill in “${found.prefill.title}”?`,
                            message: "This replaces what you've typed so far with the scanned book.",
                            confirmLabel: "Fill it in",
                            cancelLabel: "Keep mine"
                        });

                    if (!replace) {
                        return;
                    }

                }

                const shelfChoice =
                    form.elements.shelf_id.value;

                handoff =
                    openBookEditor({
                        shelfId: shelfChoice === NEW_SHELF ? shelfId : shelfChoice,
                        prefill: { ...found.prefill, status: form.elements.status.value },
                        coverUrl: found.coverUrl
                    });

                dialog.close();

            }

            catch (error) {
                console.error(error);
                toast("The scanner couldn't be opened just now.", { tone: "error" });
            }

        });

        dialog.addEventListener("close", () => {

            resolve(handoff || result);

            window.setTimeout(() => dialog.remove(), 50);

        });

        dialog.addEventListener("cancel", (event) => {

            // Escape closes, but ask first if something changed.
            if (form.dataset.dirty === "true") {

                event.preventDefault();

                confirmDialog({
                    title: "Leave without saving?",
                    message: "Your changes to this book haven't been saved yet.",
                    confirmLabel: "Leave",
                    cancelLabel: "Keep editing"
                }).then((leave) => leave && dialog.close());

            }

        });

        dialog.showModal();

        form.elements.title.focus();

    });

}


/* =========================================================
   MARKUP
========================================================= */

// A short title for the little samples (fonts and spine styles).
function sampleTitle(title) {
    const text = String(title || "").trim() || "Once upon a time";
    return text.length > 18 ? `${text.slice(0, 17)}…` : text;
}

const PAINTED_GROUP =
    { label: "Painted", test: (id) => Boolean(SPINE_PAINTED[id]) && !id.startsWith("holiday-") && !id.startsWith("set-") };

const HOLIDAY_GROUP =
    { label: "Holiday", test: (id) => id.startsWith("holiday-") };

const COLLECTION_GROUP =
    { label: "Collections", test: (id) => id.startsWith("set-") };

// The holiday spines come first from November to January.
const STYLE_GROUPS = [
    ...([10, 11, 0].includes(new Date().getMonth()) ? [HOLIDAY_GROUP, COLLECTION_GROUP, PAINTED_GROUP] : [PAINTED_GROUP, COLLECTION_GROUP, HOLIDAY_GROUP]),
    { label: "Drawn", test: (id) => Boolean(SPINE_ART[id]) },
    { label: "Simple", test: (id) => !SPINE_PAINTED[id] && !SPINE_ART[id] }
];

// Every spine style as a little spine in this book's colours.
function styleOptionsMarkup(bookTitle, spine) {

    const title =
        sampleTitle(bookTitle);

    return STYLE_GROUPS.map((group) => html`
        <p class="style-picker__group">${group.label}</p>
        <div class="style-picker__grid">
            ${SPINE_STYLES.filter((item) => group.test(item.id)).map((item) => html`
                <label class="style-picker__option" title="${item.label.replace(/^[^:]+: /, "")}">
                    <input class="visually-hidden" type="radio" name="spine_style" value="${item.id}" ${item.id === spine.style ? html`checked` : ""}>
                    <span class="style-picker__spine">${spineMarkup({ title, spine: { ...spine, style: item.id, height: "tall", thickness: "medium", ornament: spine.ornament === "none" ? "star" : spine.ornament } }, { tag: "div" })}</span>
                    <small>${item.label.replace(/^(Painted|Holiday): /, "")}</small>
                </label>
            `)}
        </div>
    `);

}


function editorMarkup(book, shelves, editing) {

    const spine =
        normalizeSpine(book.spine, book.title || String(Date.now()));

    const genres =
        [...new Set(getBooks().map((item) => item.genre).filter(Boolean))].sort();

    return html`
        <form class="book-editor__form" novalidate>

            <header class="book-editor__header">

                <div>
                    <p class="dialog-eyebrow">${editing ? "Edit book" : "Add a book"}</p>
                    <h2 class="dialog-title" id="bookEditorTitle">${editing ? book.title : "A new story for your shelves"}</h2>
                </div>

                ${editing ? "" : html`
                    <button class="button button--brass button--small book-editor__scan" type="button" data-scan>
                        ${art("ui-scan")} Scan barcode
                    </button>
                `}

                <button class="dialog-close" type="button" data-close aria-label="Close without saving">
                    ${art("ui-close", "dialog-close__art")}
                </button>

            </header>


            <div class="book-editor__body">

                <aside class="book-editor__preview" aria-label="Preview">

                    <p class="eyebrow">On the shelf</p>

                    <div class="preview-shelf">
                        <div class="preview-shelf__books" data-spine-preview>
                            ${spineMarkup({ ...book, spine }, { tag: "div" })}
                        </div>
                        <div class="preview-shelf__board"></div>
                    </div>

                    <p class="eyebrow">Cover</p>

                    <div class="preview-cover" data-cover-preview>
                        ${coverMarkup(book, { size: "medium" })}
                    </div>

                    <button class="button button--ghost button--small" type="button" data-surprise>
                        ${art("ui-sparkle")}
                        Surprise me with a design
                    </button>

                </aside>


                <div class="book-editor__fields">

                    <fieldset class="editor-section">

                        <legend>${art("tab-overview", "editor-section__art")} Book details</legend>

                        ${field("Title", input("title", book.title, 'required maxlength="300" autocomplete="off"'))}

                        <div class="field-row">
                            ${field("Author", input("author", book.author, 'maxlength="200" autocomplete="off"'))}
                            ${field("Genre", html`
                                <input class="field__input" name="genre" value="${book.genre || ""}" maxlength="80" list="genreList" autocomplete="off">
                                <datalist id="genreList">${genres.map((genre) => html`<option value="${genre}"></option>`)}</datalist>
                            `)}
                        </div>

                        <div class="field-row">
                            ${field("Publication year", input("publication_year", book.publication_year, 'type="number" min="-3000" max="3000" inputmode="numeric"'))}
                            ${field("Page count", input("page_count", book.page_count, 'type="number" min="1" inputmode="numeric"'))}
                        </div>

                        <div class="field-row">
                            ${field("ISBN", input("isbn", book.isbn, 'maxlength="20" autocomplete="off"'))}
                            ${field("Series", input("series", book.series, 'maxlength="200"'))}
                            ${field("Number in series", input("series_number", book.series_number, 'type="number" min="0" step="0.5"'))}
                        </div>

                        <p class="series-lookup">
                            <button class="text-button" type="button" data-find-series>Look up its series</button>
                            <span class="series-lookup__note" data-series-note aria-live="polite"></span>
                        </p>

                        <label class="check share-book">
                            <input type="checkbox" name="share_book">
                            <span>
                                Share this book with other readers
                                <small>Its title, author, series, ISBN, year, pages and genre go into Novellow's shared library so other readers can find it and fill their series. Never your name, notes, rating or shelves. Needs the book's ISBN.</small>
                            </span>
                        </label>

                    </fieldset>


                    <fieldset class="editor-section">

                        <legend>${art("art-reading", "editor-section__art")} Reading</legend>

                        <div class="field-row">
                            ${field("Status", select("status", READING_STATUSES, book.status))}
                            <div class="field field--rating">
                                <span class="field__label" id="ratingLabel">Rating</span>
                                ${ratingMarkup(book.rating, { name: "rating", label: "Your rating" })}
                            </div>
                        </div>

                        <div class="field-row">
                            ${dateField("Started", "date_started", book.date_started)}
                            ${dateField("Finished", "date_finished", book.date_finished)}
                        </div>

                        <div class="field-row">
                            ${field("Current page", input("current_page", book.current_page || 0, 'type="number" min="0" inputmode="numeric"'))}
                            ${field("Times read", input("times_read", book.times_read || 0, 'type="number" min="0" inputmode="numeric"'))}
                        </div>

                        <label class="check">
                            <input type="checkbox" name="is_favorite" ${book.is_favorite ? html`checked` : ""}>
                            A favourite
                        </label>

                    </fieldset>


                    <fieldset class="editor-section">

                        <legend>${art("art-books", "editor-section__art")} Library</legend>

                        ${field("Shelf", html`
                            <select class="field__input" name="shelf_id">
                                ${shelves.map((shelf) => html`
                                    <option value="${shelf.id}" ${shelf.id === book.shelf_id ? html`selected` : ""}>${shelf.name}</option>
                                `)}
                                <option value="${NEW_SHELF}" ${book.shelf_id === NEW_SHELF ? html`selected` : ""}>＋ A new shelf…</option>
                            </select>
                        `)}

                        <div data-new-shelf ${book.shelf_id === NEW_SHELF ? "" : html`hidden`}>
                            ${field("New shelf name", input("new_shelf_name", shelves.length ? "" : "My First Shelf", 'maxlength="60"'), "It will appear on your bookcase.")}
                        </div>

                    </fieldset>


                    <fieldset class="editor-section">

                        <legend>${art("ui-upload", "editor-section__art")} Cover</legend>

                        <div class="cover-picker">

                            <label class="button button--ghost cover-picker__button">
                                ${art("ui-upload")}
                                <span data-cover-label>${book.cover_path ? "Replace cover" : "Upload a cover"}</span>
                                <input class="visually-hidden" type="file" name="cover" accept="image/jpeg,image/png,image/webp">
                            </label>

                            <button class="text-button" type="button" data-remove-cover ${book.cover_path ? "" : html`hidden`}>Remove cover</button>

                        </div>

                        <p class="field__hint">JPEG, PNG or WebP. It's resized automatically. Without one, your book gets an illustrated cover in its own colours.</p>

                    </fieldset>


                    <fieldset class="editor-section editor-section--design" data-design data-painted="${String(Boolean(SPINE_PAINTED[spine.style]))}" data-ornament="${String(!SPINE_PAINTED[spine.style] && !SPINE_ART[spine.style])}">

                        <legend>${art("ui-brush", "editor-section__art")} Book design</legend>

                        <div class="design-peek">
                            <div class="design-peek__spine" data-spine-peek>
                                ${spineMarkup({ ...book, spine }, { tag: "div" })}
                            </div>
                            <button class="button button--ghost button--small" type="button" data-surprise>
                                ${art("ui-sparkle")} Surprise me
                            </button>
                        </div>

                        <p class="design-step">Spine</p>
                        <div class="style-picker" data-style-picker>
                            ${styleOptionsMarkup(book.title, spine)}
                        </div>

                        <div class="design-colours">
                            <p class="design-step">Colours</p>
                            <div class="palette-picker" role="group" aria-label="Colour pairings">
                                ${PALETTE.map((item, index) => html`
                                    <button class="palette-picker__swatch" type="button" data-palette="${index}" style="--c: ${item.color}; --a: ${item.accent}" aria-label="Colour pairing ${index + 1}"></button>
                                `)}
                            </div>
                            <div class="field-row">
                                ${colorField("Spine", "spine_color", spine.color)}
                                ${colorField("Title", "spine_text", spine.text)}
                                ${colorField("Accent", "spine_accent", spine.accent)}
                            </div>
                        </div>
                        <p class="design-note design-note--painted">A painted spine brings its own colours and pictures.</p>

                        ${fontPickerMarkup({ name: "spine_font", current: spine.font, sample: sampleTitle(book.title), label: "Title font" })}

                        <p class="design-step">Title</p>
                        <div class="chip-picker" role="radiogroup" aria-label="How the title sits">
                            ${TITLE_PANELS.map((item) => html`
                                <label class="chip-picker__option">
                                    <input class="visually-hidden" type="radio" name="spine_panel" value="${item.id}" ${item.id === spine.panel ? html`checked` : ""}>
                                    <span>${item.label}</span>
                                </label>
                            `)}
                        </div>

                        <div class="design-ornament">
                            <p class="design-step">Ornament</p>
                            <div class="ornament-picker" role="radiogroup" aria-label="Ornament">
                                ${ORNAMENTS.map((item) => html`
                                    <label class="ornament-picker__option" title="${item.label}">
                                        <input class="visually-hidden" type="radio" name="spine_ornament" value="${item.id}" ${item.id === spine.ornament ? html`checked` : ""}>
                                        ${item.id === "none" ? html`<span class="ornament-picker__none">None</span>` : motif(item.id, "ornament-picker__art")}
                                        <span class="visually-hidden">${item.label}</span>
                                    </label>
                                `)}
                            </div>
                        </div>

                        <details class="design-more">
                            <summary>Lettering and size</summary>
                            <div class="field-row">
                                ${field("Font size", select("spine_size", FONT_SIZES, spine.size))}
                                ${field("Font weight", select("spine_weight", FONT_WEIGHTS, spine.weight))}
                                ${field("Font style", select("spine_font_style", FONT_STYLES, spine.fontStyle))}
                            </div>
                            <div class="field-row">
                                ${field("Letter spacing", select("spine_spacing", LETTER_SPACING, spine.spacing))}
                                ${field("Text case", select("spine_case", TEXT_CASES, spine.textCase))}
                                ${field("Title position", select("spine_align", ALIGNMENTS, spine.align))}
                            </div>
                            <div class="field-row">
                                ${field("Height", select("spine_height", HEIGHTS, spine.height))}
                                ${field("Thickness", select("spine_thickness", THICKNESS, spine.thickness))}
                            </div>
                        </details>

                    </fieldset>

                </div>

            </div>


            <footer class="book-editor__footer">

                <p class="form-error" role="alert" hidden></p>

                <div class="book-editor__actions">

                    ${editing ? html`
                        <button class="button button--ghost book-editor__delete" type="button" data-delete>
                            ${art("ui-trash")}
                            Remove from library
                        </button>
                    ` : ""}

                    <span class="book-editor__spacer"></span>

                    <button class="button button--ghost" type="button" data-close>Cancel</button>

                    <button class="button button--primary" type="submit">
                        ${art("ui-sparkle")}
                        ${editing ? "Save changes" : "Place on shelf"}
                    </button>

                </div>

            </footer>

        </form>
    `;

}


/* =========================================================
   BEHAVIOUR
========================================================= */

function spineFromForm(form) {

    const value = (name) => form.elements[name].value;

    return {
        style: value("spine_style"),
        color: value("spine_color"),
        accent: value("spine_accent"),
        text: value("spine_text"),
        font: value("spine_font"),
        size: value("spine_size"),
        weight: value("spine_weight"),
        spacing: value("spine_spacing"),
        textCase: value("spine_case"),
        fontStyle: value("spine_font_style"),
        align: value("spine_align"),
        panel: value("spine_panel"),
        ornament: value("spine_ornament"),
        height: value("spine_height"),
        thickness: value("spine_thickness")
    };

}


function applySpineToForm(form, spine) {

    const set = (name, value) => {
        form.elements[name].value = value;
    };

    set("spine_style", spine.style);
    set("spine_color", spine.color);
    set("spine_accent", spine.accent);
    set("spine_text", spine.text);
    set("spine_font", spine.font);
    set("spine_size", spine.size);
    set("spine_weight", spine.weight);
    set("spine_spacing", spine.spacing);
    set("spine_case", spine.textCase);
    set("spine_font_style", spine.fontStyle);
    set("spine_align", spine.align);
    set("spine_panel", spine.panel);
    set("spine_ornament", spine.ornament);
    set("spine_height", spine.height);
    set("spine_thickness", spine.thickness);

}


function wireEditor(dialog, form, book, existing, onSaved, offeredCover = null) {

    const errorLine =
        form.querySelector(".form-error");

    const spinePreview =
        form.querySelector("[data-spine-preview]");

    const coverPreview =
        form.querySelector("[data-cover-preview]");

    const newShelf =
        form.querySelector("[data-new-shelf]");

    const design =
        form.querySelector("[data-design]");

    const spinePeek =
        form.querySelector("[data-spine-peek]");

    const stylePicker =
        form.querySelector("[data-style-picker]");

    let pendingCover = offeredCover;
    let pendingCoverUrl = offeredCover ? URL.createObjectURL(offeredCover) : null;
    let removeExistingCover = false;

    // The little spines in the style picker are redrawn (a moment
    // later) when what they show changes: colours, font, title…
    const styleKeyOf = (title, spine) => {
        const { style, height, thickness, align, ...shown } = spine;
        return JSON.stringify({ ...shown, title: sampleTitle(title) });
    };

    let styleKey =
        styleKeyOf(book.title, spineFromForm(form));

    let styleTimer = 0;

    const refreshStyles = (title, spine) => {

        const key =
            styleKeyOf(title, spine);

        if (key === styleKey) {
            return;
        }

        styleKey = key;

        clearTimeout(styleTimer);

        styleTimer = window.setTimeout(() => render(stylePicker, styleOptionsMarkup(title, spine)), 180);

    };


    const refreshPreview = () => {

        const previewBook = {
            ...book,
            title: form.elements.title.value.trim() || "Untitled",
            author: form.elements.author.value.trim(),
            status: form.elements.status.value,
            spine: spineFromForm(form),
            cover_path: removeExistingCover ? null : book.cover_path
        };

        render(spinePreview, spineMarkup(previewBook, { tag: "div" }));

        fitSpineTitles(spinePreview);

        render(spinePeek, spineMarkup(previewBook, { tag: "div" }));

        fitSpineTitles(spinePeek);

        // Painted spines bring their own colours; ornaments show
        // only on the simple styles.
        design.dataset.painted = String(Boolean(SPINE_PAINTED[previewBook.spine.style]));
        design.dataset.ornament = String(!SPINE_PAINTED[previewBook.spine.style] && !SPINE_ART[previewBook.spine.style]);

        form.querySelectorAll("[data-font-sample]").forEach((sample) => {
            sample.textContent = sampleTitle(form.elements.title.value.trim());
        });

        refreshStyles(form.elements.title.value.trim(), previewBook.spine);

        if (pendingCoverUrl) {

            render(coverPreview, html`
                <div class="book-cover book-cover--medium book-cover--photo">
                    <img src="${pendingCoverUrl}" alt="New cover preview">
                </div>
            `);

        }

        else {
            render(coverPreview, coverMarkup(previewBook, { size: "medium" }));
        }

        form
            .querySelectorAll("[data-color-value]")
            .forEach((label) => {
                label.textContent = form.elements[label.dataset.colorValue].value;
            });

    };


    if (offeredCover) {

        form.querySelector("[data-cover-label]").textContent = "Replace cover";
        form.querySelector("[data-remove-cover]").hidden = false;

        refreshPreview();

    }

    form.addEventListener("input", (event) => {

        form.dataset.dirty = "true";

        if (event.target.name === "cover") {
            return;
        }

        refreshPreview();

    });

    form.addEventListener("change", (event) => {

        if (event.target.name === "shelf_id") {

            newShelf.hidden = event.target.value !== NEW_SHELF;

            if (!newShelf.hidden) {
                form.elements.new_shelf_name.focus();
            }

        }

        if (event.target.name === "cover") {

            const file =
                event.target.files[0];

            if (!file) {
                return;
            }

            try {

                checkCoverFile(file);

                pendingCover = file;

                if (pendingCoverUrl) {
                    URL.revokeObjectURL(pendingCoverUrl);
                }

                pendingCoverUrl = URL.createObjectURL(file);

                removeExistingCover = false;

                form.querySelector("[data-cover-label]").textContent = file.name;
                form.querySelector("[data-remove-cover]").hidden = false;

                refreshPreview();

            }

            catch (error) {

                event.target.value = "";

                showError(error.userMessage || friendlyDataError(error));

            }

        }

        // Helpful defaults when the status changes.
        if (event.target.name === "status") {

            const status = event.target.value;

            if (status === "reading" && !form.elements.date_started.value) {
                form.elements.date_started.value = todayIso();
            }

            if (status === "finished" && !form.elements.date_finished.value) {
                form.elements.date_finished.value = todayIso();
            }

            if (status === "finished" && Number(form.elements.times_read.value) === 0) {
                form.elements.times_read.value = 1;
            }

        }

    });


    form.addEventListener("click", async (event) => {

        // The series and its number, from the catalogue, by the
        // title and author typed in.
        const lookUp =
            event.target.closest("[data-find-series]");

        if (lookUp) {

            const note =
                form.querySelector("[data-series-note]");

            const title =
                form.elements.title.value.trim();

            if (!title) {
                note.textContent = "Fill in the title first.";
                form.elements.title.focus();
                return;
            }

            await withBusy(lookUp, "Looking…", async () => {

                try {

                    const found =
                        await findSeries({ title, author: form.elements.author.value.trim() });

                    if (!found) {
                        note.textContent = "The catalogue doesn't know a series for this book. You can type it in.";
                        return;
                    }

                    form.elements.series.value = found.name;

                    if (found.number !== null) {
                        form.elements.series_number.value = found.number;
                    }

                    form.dataset.dirty = "true";
                    form.elements.series.dispatchEvent(new Event("input", { bubbles: true }));

                    note.textContent = `Found: ${found.name}${found.number !== null ? `, book ${found.number}` : ""}.`;

                }

                catch (error) {
                    console.error(error);
                    note.textContent = "The catalogue couldn't be reached. Try again in a moment.";
                }

            });

            return;

        }

        const quickDate =
            event.target.closest("[data-date-today], [data-date-clear]");

        if (quickDate) {

            const dateInput =
                form.elements[quickDate.dataset.dateToday || quickDate.dataset.dateClear];

            dateInput.value = quickDate.dataset.dateToday ? todayIso() : "";
            dateInput.dispatchEvent(new Event("input", { bubbles: true }));
            dateInput.dispatchEvent(new Event("change", { bubbles: true }));

            return;

        }

        if (event.target.closest("[data-close]")) {

            if (form.dataset.dirty === "true") {

                const leave =
                    await confirmDialog({
                        title: "Leave without saving?",
                        message: "Your changes to this book haven't been saved yet.",
                        confirmLabel: "Leave",
                        cancelLabel: "Keep editing"
                    });

                if (!leave) {
                    return;
                }

            }

            dialog.close();

        }

        const swatch =
            event.target.closest("[data-palette]");

        if (swatch) {

            const colors =
                PALETTE[Number(swatch.dataset.palette)];

            form.elements.spine_color.value = colors.color;
            form.elements.spine_accent.value = colors.accent;
            form.elements.spine_text.value = colors.text;

            form.dataset.dirty = "true";

            refreshPreview();

        }

        if (event.target.closest("[data-surprise]")) {

            applySpineToForm(form, surpriseSpine(String(Math.random())));

            form.dataset.dirty = "true";

            refreshPreview();

        }

        if (event.target.closest("[data-remove-cover]")) {

            pendingCover = null;

            if (pendingCoverUrl) {
                URL.revokeObjectURL(pendingCoverUrl);
                pendingCoverUrl = null;
            }

            removeExistingCover = Boolean(book.cover_path);

            form.elements.cover.value = "";
            form.querySelector("[data-cover-label]").textContent = "Upload a cover";
            event.target.closest("[data-remove-cover]").hidden = true;

            form.dataset.dirty = "true";

            refreshPreview();

        }

        if (event.target.closest("[data-delete]")) {

            const sure =
                await confirmDialog({
                    title: `Remove “${existing.title}”?`,
                    message: "Its journal, notes, quotes, words and review will be removed too. This can't be undone.",
                    confirmLabel: "Remove book",
                    tone: "danger"
                });

            if (!sure) {
                return;
            }

            try {

                await deleteBook(existing.id);

                toast(`“${existing.title}” was taken off your shelves.`, { tone: "success" });

                onSaved(null);

                dialog.close();

            }

            catch (error) {
                showError(friendlyDataError(error, "That book couldn't be removed. Please try again."));
            }

        }

    });


    function showError(message, input) {

        errorLine.textContent = message;
        errorLine.hidden = false;

        if (input) {

            input.setAttribute("aria-invalid", "true");
            input.focus();

        }

    }


    form.addEventListener("submit", async (event) => {

        event.preventDefault();

        errorLine.hidden = true;

        form
            .querySelectorAll("[aria-invalid]")
            .forEach((input) => input.removeAttribute("aria-invalid"));

        const values =
            readValues(form);

        const problem =
            validate(values, form);

        if (problem) {
            showError(problem.message, problem.input);
            return;
        }

        await withBusy(form.querySelector("[type=submit]"), "Shelving your book…", async () => {

            try {

                let shelfId =
                    values.shelf_id;

                if (shelfId === NEW_SHELF) {

                    const shelf =
                        await createShelf({ name: values.new_shelf_name });

                    shelfId = shelf.id;

                }

                const record = {
                    title: values.title,
                    author: values.author,
                    genre: values.genre,
                    publication_year: values.publication_year,
                    page_count: values.page_count,
                    isbn: values.isbn,
                    series: values.series,
                    series_number: values.series_number,
                    status: values.status,
                    rating: values.rating,
                    date_started: values.date_started,
                    date_finished: values.date_finished,
                    current_page: values.current_page ?? 0,
                    times_read: values.times_read ?? 0,
                    is_favorite: values.is_favorite,
                    shelf_id: shelfId,
                    spine: spineFromForm(form)
                };

                let saved;

                if (existing) {

                    // Moving shelves puts the book at the end of the new one.
                    if (existing.shelf_id !== shelfId) {
                        record.shelf_position = getBooks().filter((item) => item.shelf_id === shelfId).length;
                    }

                    saved = await updateBook(existing.id, record);

                }

                else {
                    saved = await createBook(record);
                }

                // Covers are uploaded once the book has its permanent id.
                if (pendingCover) {

                    const path =
                        await uploadCover(currentUserId(), saved.id, pendingCover);

                    const oldPath =
                        saved.cover_path;

                    saved = await updateBook(saved.id, { cover_path: path });

                    await coverUrls([path]);

                    if (oldPath) {
                        removeCover(oldPath);
                    }

                }

                else if (removeExistingCover && saved.cover_path) {

                    const oldPath =
                        saved.cover_path;

                    saved = await updateBook(saved.id, { cover_path: null });

                    removeCover(oldPath);

                }

                // Shared after saving: the reader's own book is safe
                // whatever the shared library says.
                let shared = null;

                if (values.share_book) {

                    try {

                        const status =
                            await shareBook(saved, { coverUrl: form.dataset.catalogueCover || null });

                        shared = status === "public"
                            ? "Other readers can find it now."
                            : "Thanks for sharing it. Other readers will see it once it's checked.";

                    }

                    catch (error) {
                        console.error(error);
                        shared = `It wasn't shared: ${error.userMessage || error.message || "please try again later."}`;
                    }

                }

                const shelfName =
                    getShelves().find((shelf) => shelf.id === saved.shelf_id)?.name;

                toast(
                    (existing
                        ? `“${saved.title}” was updated.`
                        : `“${saved.title}” is on your ${shelfName || ""} shelf.`)
                    + (shared ? ` ${shared}` : ""),
                    { tone: "success" }
                );

                onSaved(saved);

                form.dataset.dirty = "false";

                dialog.close();

            }

            catch (error) {

                console.error(error);

                showError(error.userMessage || friendlyDataError(error, "Your book couldn't be saved. Please try again."));

            }

        });

    });

}


function readValues(form) {

    const value = (name) => form.elements[name]?.value ?? "";

    return {
        title: value("title").trim(),
        author: textOrNull(value("author")),
        genre: textOrNull(value("genre")),
        publication_year: intOrNull(value("publication_year")),
        page_count: intOrNull(value("page_count")),
        isbn: textOrNull(value("isbn")),
        series: textOrNull(value("series")),
        series_number: numberOrNull(value("series_number")),
        status: value("status"),
        rating: numberOrNull(value("rating")),
        date_started: textOrNull(value("date_started")),
        date_finished: textOrNull(value("date_finished")),
        current_page: intOrNull(value("current_page")),
        times_read: intOrNull(value("times_read")),
        is_favorite: form.elements.is_favorite.checked,
        shelf_id: value("shelf_id"),
        new_shelf_name: value("new_shelf_name").trim(),
        share_book: Boolean(form.elements.share_book?.checked)
    };

}


function validate(values, form) {

    const elements = form.elements;

    if (!values.title) {
        return { message: "Every book needs a title.", input: elements.title };
    }

    if (values.page_count !== null && values.page_count < 1) {
        return { message: "The page count should be a positive number.", input: elements.page_count };
    }

    if (values.current_page !== null && values.current_page < 0) {
        return { message: "The current page can't be negative.", input: elements.current_page };
    }

    if (values.page_count && values.current_page > values.page_count) {
        return { message: `The current page is past the last page (${values.page_count}).`, input: elements.current_page };
    }

    if (values.date_started && values.date_finished && values.date_finished < values.date_started) {
        return { message: "The finish date is before the start date.", input: elements.date_finished };
    }

    if (values.times_read !== null && values.times_read < 0) {
        return { message: "Times read can't be negative.", input: elements.times_read };
    }

    if (values.share_book && !isbn13(values.isbn)) {
        return {
            message: values.isbn
                ? "That ISBN isn't right. Check the 10 or 13 digit number on the back of the book or by the barcode."
                : "To share this book, add its ISBN (the 10 or 13 digit number on the back or by the barcode).",
            input: elements.isbn
        };
    }

    if (values.shelf_id === NEW_SHELF && !values.new_shelf_name) {
        return { message: "Give the new shelf a name.", input: elements.new_shelf_name };
    }

    return null;

}
