/* =========================================================
   NOVELLOW
   SHARED BOOKS, FOR THE NOVELLOW ACCOUNT (about.html)

   Two lists, only for the Novellow account:
     * Shared books waiting for a look: new ones (until two
       readers share the same ISBN, or you approve them) and
       ones readers reported. Approve or hide.
     * Books needing covers: shared books with no cover. Upload
       one and every reader who finds the book sees it.
   sql/shared-books.sql checks it's the Novellow account.
========================================================= */

import { html } from "../core/helpers.js?v=__VERSION__";
import { toast, toastError, withBusy } from "../core/ui.js?v=__VERSION__";

import {
    sharedToReview,
    setSharedStatus,
    sharedNeedingCovers,
    uploadSharedCover
} from "../books/shared-books.js?v=__VERSION__";


let review = [];
let covers = [];
let ready = false;


/*
    Loads both lists. Before sql/shared-books.sql has been run,
    the section just doesn't show.
*/
export async function loadShared() {

    try {
        [review, covers] = await Promise.all([sharedToReview(), sharedNeedingCovers()]);
        ready = true;
    }

    catch (error) {
        console.warn("Shared books aren't set up yet.", error.message);
        review = [];
        covers = [];
        ready = false;
    }

}


const numberLabel = (number) =>
    Number(number) % 1 ? Number(number).toFixed(1) : String(Number(number));

const seriesLine = (book) =>
    book.series ? `${book.series}${book.series_number !== null ? `, book ${numberLabel(book.series_number)}` : ""}` : "";

const STATUS = {
    pending: "Waiting",
    public: "Public",
    hidden: "Hidden"
};


export function sharedSection() {

    if (!ready) {
        return "";
    }

    return html`
        <section class="about-card paper shared-review" id="shared-books" aria-labelledby="sharedTitle">

            <p class="eyebrow">Only the Novellow account sees this</p>
            <h2 id="sharedTitle" class="about-card__title">Shared books</h2>
            <p class="about-quiet">Books readers shared so others can find them. A book goes public by itself when two different readers share the same ISBN; you can approve one sooner, or hide one.</p>

            <h3 class="shared-review__heading">Waiting for a look ${review.length ? html`<span class="shared-review__count">${review.length}</span>` : ""}</h3>

            ${review.length ? html`
                <ul class="shared-list">
                    ${review.map((book) => html`
                        <li class="shared-item">
                            <div class="shared-item__text">
                                <strong>${book.title}</strong>
                                <span>${book.author}${book.publication_year ? ` · ${book.publication_year}` : ""}</span>
                                ${book.series ? html`<span>${seriesLine(book)}</span>` : ""}
                                <span class="shared-item__meta">
                                    ISBN ${book.isbn} · shared by ${book.sharers} ${Number(book.sharers) === 1 ? "reader" : "readers"}${Number(book.reports) ? html` · <strong>${book.reports} ${Number(book.reports) === 1 ? "report" : "reports"}</strong>` : ""}
                                    · <span class="note-status note-status--${book.status === "public" ? "done" : book.status === "hidden" ? "not_planned" : "new"}">${STATUS[book.status]}</span>
                                </span>
                            </div>
                            <div class="shared-item__actions">
                                ${book.status !== "public" || Number(book.reports) ? html`<button class="button button--primary button--small" type="button" data-shared-status="public" data-id="${book.id}">${book.status === "public" ? "Keep it" : "Approve"}</button>` : ""}
                                ${book.status !== "hidden" ? html`<button class="button button--ghost button--small" type="button" data-shared-status="hidden" data-id="${book.id}">Hide</button>` : ""}
                            </div>
                        </li>
                    `)}
                </ul>
            ` : html`<p class="about-quiet">Nothing waiting.</p>`}

            <h3 class="shared-review__heading" id="covers-to-do">Books needing covers ${covers.length ? html`<span class="shared-review__count">${covers.length}</span>` : ""}</h3>

            ${covers.length ? html`
                <p class="about-quiet">Neither catalogue had a cover for these. Upload a photo or scan of the front (JPEG, PNG or WebP) and every reader who finds the book sees it.</p>
                <ul class="shared-list">
                    ${covers.map((book) => html`
                        <li class="shared-item">
                            <div class="shared-item__text">
                                <strong>${book.title}</strong>
                                <span>${book.author}</span>
                                ${book.series ? html`<span>${seriesLine(book)}</span>` : ""}
                                <span class="shared-item__meta">
                                    ISBN ${book.isbn}${book.status === "pending" ? " · waiting for approval" : ""}
                                    · <a href="https://openlibrary.org/isbn/${book.isbn}" target="_blank" rel="noopener">Look it up</a>
                                </span>
                            </div>
                            <div class="shared-item__actions">
                                <label class="button button--primary button--small shared-item__upload">
                                    Upload cover
                                    <input type="file" accept="image/jpeg,image/png,image/webp" data-shared-cover="${book.id}" hidden>
                                </label>
                            </div>
                        </li>
                    `)}
                </ul>
            ` : html`<p class="about-quiet">Every shared book has a cover.</p>`}

        </section>
    `;

}


/*
    Wires the buttons. `redraw` reloads the page's lists.
*/
export function wireShared(content, redraw) {

    content.addEventListener("click", async (event) => {

        const button =
            event.target.closest("[data-shared-status]");

        if (!button) {
            return;
        }

        const status =
            button.dataset.sharedStatus;

        await withBusy(button, "Saving…", async () => {

            try {
                await setSharedStatus(button.dataset.id, status);
                toast(status === "public" ? "It's public: readers can find it." : "Hidden from readers.", { tone: "success" });
                await loadShared();
                redraw();
            }

            catch (error) {
                toastError(error);
            }

        });

    });

    content.addEventListener("change", async (event) => {

        const input =
            event.target.closest("[data-shared-cover]");

        const file =
            input?.files?.[0];

        if (!file) {
            return;
        }

        const label =
            input.closest("label");

        label.classList.add("is-busy");
        label.firstChild.textContent = "Uploading… ";

        try {
            await uploadSharedCover(input.dataset.sharedCover, file);
            toast("Cover added. Readers will see it when they find the book.", { tone: "success" });
            await loadShared();
            redraw();
        }

        catch (error) {
            toastError(error);
            label.classList.remove("is-busy");
            label.firstChild.textContent = "Upload cover ";
            input.value = "";
        }

    });

}
