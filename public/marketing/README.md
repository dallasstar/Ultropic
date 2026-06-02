# Marketing images

Put marketing screenshots/images here, then reference them from
`content/marketing/home.mdx`.

## How to use

1. Drop an image file in this folder, e.g. `today.png` or `structured-workout.png`.
2. In `content/marketing/home.mdx`, set the `src` (path is `/marketing/<file>`):

   ```yaml
   hero:
     image:
       src: /marketing/today.png
       alt: "The Ultropic Today screen"
       width: "440px"        # optional size

   showcase:
     side: right             # image side: left | right
     image:
       src: /marketing/structured-workout.png
       alt: "A structured interval workout"
       width: "480px"
   ```

- `src` can also be a full external URL (e.g. a CDN link) instead of a local file.
- Leave `src` empty (`""`) to fall back to the built-in product mockup.
- Recommended: export at 2× for sharpness (e.g. ~880px wide for a 440px slot),
  PNG for UI screenshots.
