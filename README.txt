Team Operations Portal — Arranged Code Text Files
==================================================

This folder contains the 6 screens of the Team Operations Portal,
separated from the combined snippet and formatted into individual
self-contained text files.

Files
-----
1. 01-login.txt
   Screen : Team Operations Portal — Login (Sign In)
   Features: Email & password inputs, show/hide password toggle,
             inline validation feedback, sign-in state simulation.

2. 02-form-builder.txt
   Screen : Dynamic Form Builder (Forms)
   Features: Editable form title & subtitle, stacked question cards
             (Dropdown, Number, Short Text), required toggle switches,
             add/delete question cards, Save Form feedback.

3. 03-tasks.txt
   Screen : Task Management — Assigned Tasks (Tasks)
   Features: Active task cards with Pending/Completed status badges,
             assignee initials & due dates, Open Form button feedback.

4. 04-reports.txt
   Screen : Analytics & Reports — Daily Store Checklist (Reports)
   Features: Form & date range selectors, KPI metric cards
             (Submissions, Completed, Pending), team performance table,
             dynamic form responses table, html2canvas PNG capture.

5. 05-report-format-setup.txt
   Screen : Report Format Setup (Reports)
   Features: Editable report header title, brand logo upload box,
             dynamic required data fields list (add/remove fields),
             KPI Summary & Signature Box toggle switches.

6. 06-create-export-report.txt
   Screen : Create & Export Report (Reports)
   Features: Segmented tabs (Enter Data / Design & Export), live store
             scorecard calculation (% of ACH, total attachment & %),
             color theme swatches, layout style chips, PNG download.

7. shared-config.txt
   Contents: Common Tailwind CSS configuration and shared base CSS
             extracted for reference.

How to Preview Any Screen
-------------------------
Each numbered file (01 through 06) is a complete, standalone HTML
document. To preview a screen in a web browser:
  1. Copy the .txt file (e.g., 01-login.txt).
  2. Rename the copy to end with .html (e.g., 01-login.html).
  3. Double-click the .html file to open it in your browser.

Note: Tailwind CSS, Google Fonts (Inter, Spline Sans Mono), Material
Symbols icons, and html2canvas (for screens 04 and 06) are loaded via
CDN, so an internet connection is needed for full styling and export.

Navigation Structure
--------------------
Screens 02–06 share a consistent 4-tab bottom navigation bar:
  - Forms   (#forms)   -> 02-form-builder.txt
  - Tasks   (#tasks)   -> 03-tasks.txt
  - Reports (#reports) -> 04-reports.txt (sub-screens: 05, 06)
  - Users   (#users)   -> (not yet provided)

Complete Web Application Blueprint (webapp/ folder)
---------------------------------------------------
See the webapp\ subfolder for the complete modular web application
text files (architecture spec, database schema, API endpoints, SPA
HTML, CSS, Tailwind config, localStorage data store, full JS controller,
and step-by-step run instructions):

  - webapp\00-architecture-spec.txt
  - webapp\01-index-html.txt
  - webapp\02-styles-css.txt
  - webapp\03-tailwind-config-js.txt
  - webapp\04-store-js.txt
  - webapp\05-app-js.txt
  - webapp\06-run-instructions.txt
