# ME CP/MP Project Portal

Portal for the B.Tech. Mechanical Engineering Major Project (MP) and Comprehensive Project (CP), School of Technology, PDEU, following the CP/MP Policy Version 2.0.

- **Students** (`index.html`): log in with roll number (password set at first login), upload the CP offer letter or confirmation e-mail (PDF) with company and industry-supervisor details, and enter CPI and three supervisor choices.
- **Coordinator** (`admin.html`): verify or return CP confirmations (NOC flag), enter official CPI, run the allotment, adjust by hand, publish, and download CSV lists.

## Allotment rule

Every faculty member gets the same number of project groups (department decision, Dec 2026). An in-house MP project with one or two students is one group; each verified CP student is one group.

1. In-house MP projects agreed with supervisors are imported as fixed allotments with their project title (`POST /api/admin/allot/import`). Students with the same supervisor and title form one group.
2. The target is the expected number of groups divided by the number of active faculty, rounded up.
3. CP students are taken in order of CPI (official CPI if entered, otherwise the student's entry; ties by earlier submission, then roll number) and given the first of their three choices whose supervisor is below the target. A faculty member with 3 in-house groups and a target of 4 therefore takes at most one CP student. Students whose choices are full, or who gave none, go to the faculty member with the fewest groups.
4. MP students without an in-house project are not placed by the run; the coordinator places them (as groups of one or two) with faculty who still have room. Publishing needs every student placed.

Allotments set by hand or imported are kept on re-runs.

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
