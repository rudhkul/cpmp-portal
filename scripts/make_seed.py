"""Build private/seed.sql (students + faculty) for the D1 database.

Students: Semester VII eligible list (PDF, via pdftotext) for 23BME*.
Faculty:  faculty.csv of the ME department portal, minus those no longer in the department.
Usage: python3 scripts/make_seed.py <eligible_list.pdf> <faculty.csv> > private/seed.sql
"""
import csv, re, subprocess, sys

EXCLUDE = {"manjeet.keshav@sot.pdpu.ac.in", "surendra.singh@sot.pdpu.ac.in"}


def q(s):
    return "NULL" if s is None else "'" + str(s).replace("'", "''") + "'"


def students(pdf):
    txt = subprocess.run(["pdftotext", "-layout", pdf, "-"], capture_output=True, text=True, check=True).stdout
    out = []
    for line in txt.splitlines():
        m = re.match(r"\s*\d+\s+Mechanical\s+(\d{2}BME\d{3}D?)\s+(.+?)\s{2,}(Div-\d)\s+(\S+)", line)
        if m:
            out.append((m.group(1), " ".join(m.group(2).split()), m.group(3)))
    return out


def faculty(path):
    rows = []
    for r in csv.DictReader(open(path)):
        email = r["email"].strip()
        if email.lower() in EXCLUDE:
            continue
        rows.append((email.split("@")[0].lower(), r["fullName"].strip(), email))
    rows.sort(key=lambda r: re.sub(r"^(Dr\.|Prof\.)\s*", "", r[1]).lower())
    return rows


def main():
    st = students(sys.argv[1])
    fa = faculty(sys.argv[2])
    print(f"-- {len(st)} students, {len(fa)} faculty", file=sys.stderr)
    for roll, name, div in st:
        print(f"INSERT INTO students (roll, name, email, division) VALUES ({q(roll)}, {q(name)}, {q(roll + '@sot.pdpu.ac.in')}, {q(div)}) "
              "ON CONFLICT(roll) DO UPDATE SET name = excluded.name, division = excluded.division;")
    for i, (fid, name, email) in enumerate(fa):
        print(f"INSERT INTO faculty (id, name, email, active, sort) VALUES ({q(fid)}, {q(name)}, {q(email)}, 1, {i}) "
              "ON CONFLICT(id) DO UPDATE SET name = excluded.name, email = excluded.email, sort = excluded.sort;")


if __name__ == "__main__":
    main()
