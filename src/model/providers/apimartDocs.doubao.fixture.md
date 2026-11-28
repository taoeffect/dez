> ## Documentation Index
> Fetch the complete documentation index at: https://docs.apimart.ai/llms.txt
> Use this file to discover all available pages before exploring further.

# seedance-1-0-pro Video Generation

>  - Async processing mode, returns task ID for subsequent queries
- Supports text-to-video, image-to-video (first frame/last frame)
- Supports landscape, portrait, and square aspect ratios 

```bash cURL theme={null}
curl --request POST \
  --url https://api.apimart.ai/v1/videos/generations \
  --header 'Authorization: Bearer <token>' \
  --header 'Content-Type: application/json' \
  --data '{
    "model": "seedance-1-0-pro-fast",
    "prompt": "A cute kitten playing in the sunlight, fluffy fur, bright eyes",
    "duration": 5,
    "aspect_ratio": "16:9",
    "resolution": "1080p"
  }'
```

## Request Parameters

**model** `string` *required*

Video generation model name

Supported models:

* `seedance-1-0-pro-fast` - Fast version, quick generation, suitable for preview and iteration
* `seedance-1-0-pro-quality` - High-quality version, longer generation time, better quality

**nsfw\_check** `boolean` (default: false)

Whether to run content moderation before submitting the video task.

* `true`: use `omni-moderation-latest` to review prompts and input images
* `false` or omitted: do not send a moderation request, adding no moderation cost or latency (default)

**prompt** `string` *required*

Video content description

Describe scenes, actions, styles in detail for better generation results

Example: `"Sunset at the beach, golden sunlight on the sea, waves gently hitting the sand"`

**duration** `integer` (default: 5)

Video duration (seconds)

Supported range: `2` \~ `12` seconds

Default: `5`

**aspect\_ratio** `string` (default: 16:9)

Video aspect ratio

Options:

* `16:9` - Landscape
* `9:16` - Portrait
* `1:1` - Square
* `4:3` - Traditional ratio
* `3:4` - Vertical traditional ratio
* `21:9` - Ultra-wide

Default: `16:9`

**resolution** `string` (default: 1080p)

Video resolution

Options:

* `480p` - Standard definition
* `720p` - High definition
* `1080p` - Full HD

Default: `1080p`

**seed** `integer`

Seed integer for controlling the randomness of generated content

Value range: Integer between `-1` and `2^32-1`

> [!NOTE]
>
> * With the same request, if the model receives different seed values (e.g., not specifying seed or setting seed to -1, which will use a random number), different results will be generated
> * With the same request, if the model receives the same seed value, similar results will be generated, but not guaranteed to be identical
