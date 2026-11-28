> ## Documentation Index
> Fetch the complete documentation index at: https://docs.apimart.ai/llms.txt
> Use this file to discover all available pages before exploring further.

# MiniMax-H3 Video Generation

>  - Async processing mode, returns a task ID for subsequent queries
- Supports text-to-video, image-to-video (first / last / first+last frame), and multimodal reference-to-video (reference images + videos + audio)
- Supports 2K / 768P resolution, duration 4 ~ 15 seconds, with audio track
- Shares the same submit and query APIs as MiniMax-Hailuo-02 / MiniMax-Hailuo-2.3 

```bash cURL theme={null}
curl --request POST \
  --url https://api.apimart.ai/v1/videos/generations \
  --header 'Authorization: Bearer <token>' \
  --header 'Content-Type: application/json' \
  --data '{
    "model": "MiniMax-H3",
    "prompt": "A boy playing basketball by the sea at dusk, waves crashing, cinematic camera work",
    "duration": 5,
    "resolution": "2K",
    "aspect_ratio": "16:9"
  }'
```

## Request Parameters

### Common Fields

**model** `string` *required*

Fixed value: `MiniMax-H3`

> [!WARNING]
>
> **`model` is required and must be sent explicitly.** Clients already integrated with Hailuo can switch by setting `model` to `MiniMax-H3`.

**nsfw\_check** `boolean` (default: false)

Whether to run content moderation before submitting the video task.

* `true`: use `omni-moderation-latest` to review prompts and input images
* `false` or omitted: do not send a moderation request, adding no moderation cost or latency (default)

**prompt** `string` *required*

Video content description. **Required and non-empty in every scenario**, max **7000** characters per request.

Describe scene, subject, motion, and style in detail for better results.

Example: `"A boy playing basketball by the sea at dusk, waves crashing, cinematic camera work"`

**duration** `integer` (default: 5)

Output duration (seconds)

* Range: integer from `4` to `15`
* Default: `5`

**resolution** `string` (default: 2K)

Video resolution

Options:

* `2K` (default)
* `768P`

**aspect\_ratio** `string`

Aspect ratio. You may also pass `size` or `ratio` with the same effect.

Allowed ratios: `21:9`, `16:9`, `4:3`, `1:1`, `3:4`, `9:16`

Behavior by scenario is described in “Aspect Ratio Rules” below.

**watermark** `boolean` (default: false)

Whether to add an AIGC watermark

Default: `false`

Compatible alias: `aigc_watermark`

**webhook** `string`

URL that receives a push when the task reaches a terminal state (success / failure)

> [!NOTE]
>
> Use `webhook`. Do not pass the official `callback_url`. `callback_url` is reserved for internal use and is not accepted from users.

### Image-to-Video Fields

For **first / last frame** image-to-video, specify roles explicitly. Do not infer from `image_urls` count.

**first\_frame\_image** `string`

First-frame image URL

When provided, this image is used as the **starting frame** of the video.

**last\_frame\_image** `string`

Last-frame image URL

When provided, this image is used as the **ending frame**. Combine with `first_frame_image` for first+last frame control.

### Multimodal Reference Fields

**image\_urls** `string[]`

Array of reference image URLs

> [!WARNING]
>
> **Every image in `image_urls` is treated as a reference image (`reference_image`)**, regardless of count. They are never auto-mapped to first / first+last frames by length.

* Count: ≤ **9**

**video\_urls** `string[]`

Array of reference video URLs

* Count: ≤ **3**
* Format and limits: see “Input Media Limits” below

**audio\_urls** `string[]`

Array of reference audio URLs

* Count: ≤ **3**
* Cannot be used alone; must be paired with a reference image or reference video

### Shared Image Array (Optional Form)

**image\_with\_roles** `object[]`

Role-tagged image array. Can replace `first_frame_image` / `last_frame_image` / `image_urls`. Each element:

**image\_with\_roles element**

**url** `string` *required*

Image URL

**role** `string` *required*

Image role. Allowed values:

* `first_frame` (also accepts `first`) — first frame (I2V)
* `last_frame` (also accepts `last`) — last frame (I2V)
* `reference_image` (also accepts `reference`) — reference image (R2V)

Example (first + last frame):

```json theme={null}
{
  "image_with_roles": [
    {"url": "https://example.com/start.png", "role": "first_frame"},
    {"url": "https://example.com/end.png", "role": "last_frame"}
  ]
}
```

Example (reference image):

```json theme={null}
{
  "image_with_roles": [
    {"url": "https://example.com/char.png", "role": "reference_image"}
  ]
}
```

## Request Examples

### Case 1: Text-to-Video

```json theme={null}
{
  "model": "MiniMax-H3",
  "prompt": "A boy playing basketball by the sea at dusk, waves crashing, cinematic camera work",
  "duration": 6,
  "resolution": "2K",
  "aspect_ratio": "16:9"
}
```

### Case 2: Image-to-Video — First Frame

```json theme={null}
{
  "model": "MiniMax-H3",
  "prompt": "Pull focus to the people in the background and add more steam to the ramen bowl.",
  "first_frame_image": "https://cdn.example.com/ramen.png",
  "duration": 5,
  "resolution": "2K"
}
```

### Case 3: Image-to-Video — First + Last Frame

```json theme={null}
{
  "model": "MiniMax-H3",
  "prompt": "Camera slowly transitions from morning light to sunset",
  "first_frame_image": "https://cdn.example.com/morning.png",
  "last_frame_image": "https://cdn.example.com/sunset.png",
  "duration": 8
}
```

### Case 4: Multimodal Reference-to-Video

```json theme={null}
{
  "model": "MiniMax-H3",
  "prompt": "Character speaks: Follow the wind, live free. Leave worries behind, enjoy the moment. Voice references audio 1",
  "image_with_roles": [
    {"url": "https://cdn.example.com/char.png", "role": "reference_image"}
  ],
  "video_urls": ["https://cdn.example.com/ref_motion.mp4"],
  "audio_urls": ["https://cdn.example.com/ref_voice.mp3"],
  "duration": 5,
  "resolution": "2K"
}
```

### Case 5: First + Last Frame via image\_with\_roles

```json theme={null}
{
  "model": "MiniMax-H3",
  "prompt": "Camera slowly transitions from morning light to sunset",
  "image_with_roles": [
    {"url": "https://cdn.example.com/morning.png", "role": "first_frame"},
    {"url": "https://cdn.example.com/sunset.png", "role": "last_frame"}
  ],
  "duration": 8
}
```

> [!NOTE]
>
> **Query Task Results**
>
> Video generation is asynchronous and returns a `task_id` on submit. Use the [Get Task Status](https://docs.apimart.ai/en/api-reference/tasks/status.md) endpoint to poll progress and results.
>
> Recommended poll interval: every **5 \~ 10 seconds**. Client timeout: **15 minutes**. On success, `result.videos[0].url` is the mp4 URL. Video URLs expire in about **24 hours** — save them promptly. Failed tasks are automatically refunded.


This documentation is built and hosted on [Mintlify](https://mintlify.com), a developer documentation platform.
