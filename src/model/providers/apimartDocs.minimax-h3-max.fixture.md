> ## Documentation Index
> Fetch the complete documentation index at: https://docs.apimart.ai/llms.txt
> Use this file to discover all available pages before exploring further.

# MiniMax-H3-Max Video Generation

>  - MiniMax Video Generation V2 fast model with asynchronous task submission
- Supports text-to-video, first/last-frame control, and multimodal reference generation
- Supports 480P / 768P / 1080P, durations of 5–15 seconds, with audio
- Supports reference images, videos, and audio; 2K and middle frames are not supported 

> [!NOTE]
>
> **Model selection:** Use `MiniMax-H3-Max` for fast text-to-video, first/last-frame control, or multimodal reference generation at 480P, 768P, or 1080P. For 2K or middle frames, use [MiniMax-H3](https://docs.apimart.ai/en/api-reference/videos/minimax-h3/generation.md).

```bash cURL theme={null}
curl --request POST \
  --url https://api.apimart.ai/v1/videos/generations \
  --header 'Authorization: Bearer <token>' \
  --header 'Content-Type: application/json' \
  --data '{
    "model": "MiniMax-H3-Max",
    "prompt": "A detective in a trench coat turns around on a neon-lit street in the rain. The camera slowly pushes in as reflections shimmer on the pavement.",
    "duration": 5,
    "resolution": "768P",
    "aspect_ratio": "16:9"
  }'
```

## Request parameters

**model** `string` *required*

Fixed value: `MiniMax-H3-Max`

Model IDs are case-insensitive; `minimax-h3-max` is also accepted.

**nsfw\_check** `boolean` (default: false)

Whether to run content moderation before submitting the video task.

* `true`: use `omni-moderation-latest` to review prompts and input images
* `false` or omitted: do not send a moderation request, adding no moderation cost or latency (default)

**prompt** `string` *required*

A non-empty description of the video. Required in every mode.

Maximum: `7000` characters.

**duration** `integer` (default: 5)

Video duration in seconds.

* Integer from `5` to `15`
* Default: `5`
* 4 seconds is not supported

**resolution** `string` (default: 768P)

Output resolution: `480P`, `768P` (default), or `1080P`.

At `1080P`, omit both `watermark` and its alias `aigc_watermark`, even when the value is `false`.

> [!WARNING]
>
> `2K`, `1440P`, and `2048P` are not supported. Invalid values return HTTP 400 and are not silently downgraded.

**aspect\_ratio** `string`

Output aspect ratio. The aliases `size` and `ratio` are also accepted.

Text-to-video values: `21:9`, `16:9`, `4:3`, `1:1`, `3:4`, `9:16`.

* T2V without this field, or with `adaptive`: falls back to `16:9`
* I2V: determined by the input image; this field is ignored
* Multimodal references: optional; defaults to `adaptive`, or specify an explicit ratio

**first\_frame\_image** `string`

Public image URL used as the video's first frame.

**last\_frame\_image** `string`

Public image URL used as the video's last frame. It can be used alone or together with `first_frame_image`.

**image\_with\_roles** `object[]`

Role-based image array that can replace `first_frame_image`, `last_frame_image`, or `image_urls`.

**image\_with\_roles item**

**url** `string` *required*

Public image URL

**role** `string`

Supported roles:

* `first_frame`; aliases include `first` and `start`
* `last_frame`; aliases include `last`, `end_frame`, and `tail`
* `reference_image`: reference image; alias `reference`; an empty role is treated as a reference image

Up to one first frame and one last frame. Reference images in this array and `image_urls` together must not exceed `9`. Frame roles cannot be mixed with reference-image roles.

**image\_urls** `string[]`

Public reference-image URL array. Together with reference images in `image_with_roles`, at most `9` images. All images are treated as references, never automatically as first/last frames. For first-frame control, use `first_frame_image` or the `first_frame` role.

**video\_urls** `string[]`

Public reference-video URL array; a single video can also use `video_url` (string). At most `3` clips, each `2`–`15` seconds, with a combined reference-video duration of at most `15` seconds.

Reference-video duration is read at submission for billing. If it cannot be read, HTTP 400 is returned synchronously; no task is created or charged.

**audio\_urls** `string[]`

Public reference-audio URL array; a single clip can also use `audio_url` (string). At most `3` clips, each `2`–`15` seconds, with a combined reference-audio duration of at most `15` seconds. Must accompany at least one reference image or video; audio alone is not supported.

**watermark** `boolean` (default: false)

Whether to add an AIGC watermark. Alias: `aigc_watermark`.

Watermarks are only supported at `480P` / `768P`. At `1080P`, omit both `watermark` and its alias `aigc_watermark`, even when the value is `false`.

**webhook** `string`

Receives a notification when the task reaches a successful or failed terminal state.

> [!NOTE]
>
> Use `webhook`, not MiniMax's `callback_url`. The gateway reserves `callback_url` for internal polling acceleration.

## Examples

### First-frame image-to-video

```json theme={null}
{
  "model": "MiniMax-H3-Max",
  "prompt": "The camera slowly pushes in as steam rises and people move in the background.",
  "first_frame_image": "https://cdn.example.com/ramen.png",
  "duration": 5,
  "resolution": "480P"
}
```

### First-and-last-frame image-to-video

```json theme={null}
{
  "model": "MiniMax-H3-Max",
  "prompt": "The scene gradually transitions from morning to sunset.",
  "first_frame_image": "https://cdn.example.com/morning.png",
  "last_frame_image": "https://cdn.example.com/sunset.png",
  "duration": 8,
  "resolution": "768P"
}
```

### 1080P text-to-video

At `1080P`, omit both `watermark` and its alias `aigc_watermark`, even when the value is `false`.

```json theme={null}
{
  "model": "MiniMax-H3-Max",
  "prompt": "Sunset on the coast, waves gently washing the beach, a slow camera push-in, cinematic texture.",
  "duration": 5,
  "resolution": "1080P",
  "aspect_ratio": "16:9"
}
```

### Multimodal reference generation

Each reference video and audio clip must be 2–15 seconds. Video and audio totals are calculated separately, each at most 15 seconds. Trim overlong media before submission; it is not valid input.

```json theme={null}
{
  "model": "MiniMax-H3-Max",
  "prompt": "The character from the reference image runs through the scene from the reference video, following the rhythm of the reference audio.",
  "image_urls": [
    "https://cdn.example.com/role.png"
  ],
  "video_urls": [
    "https://cdn.example.com/scene.mp4"
  ],
  "audio_urls": [
    "https://cdn.example.com/beat.mp3"
  ],
  "duration": 6,
  "resolution": "1080P",
  "aspect_ratio": "16:9"
}
```
