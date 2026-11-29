> ## Documentation Index
> Fetch the complete documentation index at: https://docs.apimart.ai/llms.txt
> Use this file to discover all available pages before exploring further.

# MAGI-2 Video Generation

> Generate video from text, first and last frames, or image, video and audio references. Fixed 1080p output, 4–30 seconds, with audio enabled by default.

```bash cURL theme={null}
curl --request POST \
  --url https://api.apimart.ai/v1/videos/generations \
  --header 'Authorization: Bearer <token>' \
  --header 'Content-Type: application/json' \
  --data '{
  "model": "magi-2",
  "prompt": "A red paper boat drifts along a gutter on a rainy night, macro camera, with the sound of rain",
  "duration": 5,
  "aspect_ratio": "9:16",
  "generate_audio": true,
  "nsfw_check": true
}'
```

## Request parameters

**model** `string` *required*

`magi-2`

**nsfw\_check** `boolean` (default: false)

Whether to run content moderation before submitting the video task.

* `true`: use `omni-moderation-latest` to review prompts and input images
* `false` or omitted: do not send a moderation request, adding no moderation cost or latency (default)

**prompt** `string` *required*

Required in all three modes, up to 15,000 characters. Describe the scene, action, camera and sound; put spoken dialogue in quotation marks.

**duration** `integer` (default: 5)

Whole seconds from `4` to `30`, default `5`. Explicit `0`, fractional values and out-of-range values return HTTP 400. Omit this field to use the default.

**seconds** `integer`

Alias for `duration`. If both are sent, their values must match.

**resolution** `string` (default: 1080p)

Only `1080p` is supported; omitting the field also produces 1080p. Other values return HTTP 400.

**aspect\_ratio** `string`

Text-to-video and reference-to-video support `16:9` (default), `9:16`, `1:1`, `4:3`, `3:4` and `21:9`. Image-to-video supports the first five ratios, excluding `21:9`; omit the field or use `auto` to follow the first frame’s aspect ratio. Output resolution remains 1080p.

**generate\_audio** `boolean` (default: true)

Whether to generate audio, default `true`. Set to `false` for output without an audio track. If `audio` is also sent, the values must match.

**audio** `boolean`

Alias for `generate_audio`; the values must not conflict. Send reference audio through `audio_urls`.

**seed** `integer`

An integer from `0` to `2147483647`. Omit it or send `-1` for a random seed. A fixed seed can make results with identical parameters more similar, but does not guarantee identical output.

**omni\_reference\_task\_type** `string` (default: auto)

Supports `auto` (default) and `reference`. Explicitly set `reference` when using multiple `image_urls` as reference images. `edit` and `extend` are unsupported.

**image\_urls** `string[]`

Each item must be a public HTTP(S) image URL. The 2-image limit applies only to image-to-video: the first frame and optional last frame. This mode applies when only images are supplied, with no reference video or audio, no explicit `reference`, and no `reference_image` role. In reference mode, this entire array contains references and shares a combined limit of 10 with `reference_image` entries in `image_with_roles`, whether the mode is selected automatically or explicitly.

**first\_frame\_image** `string`

Public HTTP(S) URL of the first frame. Choose either the dedicated frame fields or `image_urls`.

**last\_frame\_image** `string`

Optional public HTTP(S) URL of the last frame, used together with a first frame. Choose either the dedicated frame fields or `image_urls`.

**image\_with\_roles** `object[]`

Each item contains `url` (a public HTTP(S) image URL) and `role`: `first_frame`, `last_frame` or `reference_image`. Image-to-video allows at most one first frame and one last frame. The `reference_image` role selects reference mode; these images and those in `image_urls` share a combined limit of 10.

**video\_urls** `string[]`

Up to 5 reference videos, each 2–30 seconds, with a combined duration of at most 30 seconds recommended; the upstream service may truncate excess duration. Use an array of public HTTP(S) URLs. The singular `video_url` field is unsupported.

**audio\_urls** `string[]`

Up to 5 reference audio clips, each 2–30 seconds, with a combined duration of at most 30 seconds recommended; the upstream service may truncate excess duration. Each item must be a public HTTP(S) URL.

## Request examples

### First and last frames

```json theme={null}
{
  "model": "magi-2",
  "prompt": "The girl slowly turns and smoothly transitions to the pose in the last frame, with soft lighting",
  "image_urls": [
    "https://example.com/start.jpg",
    "https://example.com/end.jpg"
  ],
  "duration": 5
}
```

With one image, only a first frame is supplied. Omitting `aspect_ratio` follows its aspect ratio. You may use `first_frame_image` and `last_frame_image` instead of the example’s `image_urls`.

### Image-only references

```json theme={null}
{
  "model": "magi-2",
  "prompt": "The characters from both reference images meet in the same garden, preserving their distinctive appearances",
  "image_urls": [
    "https://example.com/reference-1.jpg"
  ],
  "image_with_roles": [
    {
      "url": "https://example.com/reference-2.jpg",
      "role": "reference_image"
    }
  ],
  "omni_reference_task_type": "reference",
  "aspect_ratio": "16:9",
  "duration": 5
}
```

### Mixed image, video and audio references

```json theme={null}
{
  "model": "magi-2",
  "prompt": "Use the reference video’s camera movement, the girl’s appearance from the image and the musical style of the audio to show her walking on a beach at sunset",
  "image_urls": [
    "https://example.com/girl.jpg"
  ],
  "video_urls": [
    "https://example.com/camera.mp4"
  ],
  "audio_urls": [
    "https://example.com/bgm.mp3"
  ],
  "omni_reference_task_type": "reference",
  "aspect_ratio": "16:9",
  "duration": 8
}
```
