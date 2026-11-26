# How the profile card works

| File | What it is |
| --- | --- |
| `config.json` | All the text on the card. Edit this, nothing else. |
| `ascii/dark.txt`, `ascii/light.txt` | The ASCII portrait for each theme. |
| `update_card.py` | Fetches live stats and redraws both SVGs (standard library only). |
| `dark_mode.svg`, `light_mode.svg` | The generated cards. Don't edit by hand. |
| `stats.json` | Last stats fetched, reused if the API is unreachable. |
| `.github/workflows/update-card.yml` | Redraws the card daily and on every push. |
| `tools/portrait_to_ascii.py` | Optional: rebuilds the portrait from a new photo. |

## Change the text

Edit `config.json` on GitHub and commit. The Action redraws the card in about a minute.

- `fields` is a list of `[label, value]` pairs. Add, remove or reorder them freely.
- `{uptime}` is replaced with the time since `career_start` (`YYYY`, `YYYY-MM` or `YYYY-MM-DD`).
- The dotted leaders, column width and card size adjust to your text. If the card grows
  past about 1040 px, the Action logs a warning so you can shorten the longest value.

## Stats

Repos, Stars and Followers count your public repositories. Commits is the number of
commit contributions GitHub credits to you, summed year by year since you joined.
With the default `GITHUB_TOKEN` that covers public repositories only. To include
private ones too, add a personal access token as a repository secret named
`CARD_TOKEN`. The workflow uses it automatically when it exists.

## Run it locally

```sh
python update_card.py --offline          # redraw from config.json + stats.json
GITHUB_TOKEN=$(gh auth token) python update_card.py   # fetch live stats
```

## New photo

```sh
pip install opencv-python numpy
python tools/portrait_to_ascii.py path/to/photo.jpg
python update_card.py --offline
```

The tool removes the background, keeps head and shoulders, and writes both art files.
`--crop` and `--face` take `x0,y0,x1,y1` fractions of the photo if your framing differs.
Keep the photo itself out of the repo (`.gitignore` already blocks common image types).
