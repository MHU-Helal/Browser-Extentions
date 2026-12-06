# Browser Extensions Collection

A collection of lightweight, privacy-first browser extensions built with **Manifest V3** for Microsoft Edge and Chromium-based browsers.

Each extension is maintained on its own dedicated branch so it can be developed, packaged, and submitted to browser add-on stores independently.

---

## Repository Structure (Branches)

| Branch | Extension | Description | Store Status |
| :--- | :--- | :--- | :--- |
| `main` | Repository Index | Overview, branch directory, and shared installation/packaging guide. | — |
| `tab-auto-reloader` | **Tab Auto Reloader** | Automatically reload selected tabs on fixed or randomized intervals with a live icon counter and active/idle conditions. | Ready for Store |
| `<extension-name>` | *Upcoming Extension* | *Add your next extension branch here.* | Planned |

---

## Switching to an Extension Branch

To work on or install a specific extension, clone the repository and check out its branch:

```bash
git clone [https://github.com/MHU-Helal/Browser-Extentions.git](https://github.com/MHU-Helal/Browser-Extentions.git)
cd MHU-Helal/Browser-Extentions
git checkout tab-auto-reloader
