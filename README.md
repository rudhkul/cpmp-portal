# ME CP/MP Project Portal

Portal for the B.Tech. Mechanical Engineering Major Project (MP) and Comprehensive Project (CP), School of Technology, PDEU, following the CP/MP Policy Version 2.0.

- **Students** (`index.html`): log in with roll number (password set at first login), upload the CP offer letter or confirmation e-mail (PDF) with company and industry-supervisor details, and enter CPI and three supervisor choices.
- **Coordinator** (`admin.html`): verify or return CP confirmations (NOC flag), enter official CPI, run the allotment, adjust by hand, publish, and download CSV lists.

## Allotment rule

CP (verified only) and MP students are allotted separately. Within each, students are taken in order of CPI (official CPI if entered, otherwise the student's entry; ties by earlier submission, then roll number) and given the first of their three choices that still has a seat. With *n* students and *F* active faculty, each faculty member gets ⌊n/F⌋ or ⌊n/F⌋+1 students of that type. Students whose choices are full, or who gave none, are placed with the faculty member who has the fewest. Allotments set by hand are kept on re-runs.

## Structure

- `docs/`: static site served by GitHub Pages (no data in it).
- `worker/`: Cloudflare Worker API with D1 (records) and KV (PDFs). Free tier.
- `scripts/make_seed.py`: builds the student and faculty seed from the Semester VII eligible list and the department faculty list (output in `private/`, not committed).

## Tests

```
cd worker && npm test                       # allotment rules
npx wrangler dev --local                    # then, in another shell:
node test/e2e/e2e.mjs                       # full API flow against the local worker
```
