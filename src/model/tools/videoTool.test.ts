import { describe, expect, it } from 'vitest'
import { MAX_SAVED_CLIP_BYTES } from '../chat/mediaFiles'
import { mediaTagText } from '../chat/mediaTags'
import type { Section } from '../chat/types'
import { reply, user } from '../streams/testing'
import { appsPath } from './appsTool'
import { CONVERSATION, CONVERSATION_ID, FILM, FOCO, FONT_CONVERSATION, OPUS, PLAN, probeOutput, RED, refusal, SKY, SONG, videoContext, VP9, WEBM } from './testing'
import type { ToolArguments } from './types'
import { SHIPPED_FONTS } from './videoFonts'
import {
  clipFacts,
  commandLineWords,
  DEFAULT_VIDEO_TIMEOUT_SECONDS,
  FFMPEG_FIXED_ARGS,
  ffmpegCall,
  ffmpegCommand,
  ffmpegRunResult,
  ffmpegSaveResult,
  ffmpegStateText,
  ffprobeCall,
  ffprobeFailedText,
  ffprobeResultText,
  joinClipsCall,
  joinPlan,
  joinProbeArgs,
  joinProbeFailedText,
  joinRunResult,
  MAX_SAVED_WORK_FILES,
  MAX_VIDEO_OUTPUT_FILES,
  OutputStart,
  outputFiles,
  PROGRAM_OUTPUT_CAP,
  ProgramLog,
  savedOutputFiles,
  VIDEO_TOOL,
  VIDEO_TOOL_DEFINITION,
  videoInputsText,
  type ClipFacts,
  type JoinPlan,
  type OutputFiles,
  type SavedFiles,
} from './videoTool'

// The arguments that ffmpeg gets for the command line `text`, without the
// ones that Dez adds.
function ffmpegWords(text: string, sections: Section[] = CONVERSATION): string[] {
  return ffmpegCall({ arguments: text }, videoContext(sections)).args.slice(FFMPEG_FIXED_ARGS.length)
}

function subcommand(name: string) {
  const found = VIDEO_TOOL.subcommands.find((candidate) => candidate.name === name)
  if (!found) throw new Error(`The video tool has no subcommand ${name}.`)
  return found
}

describe('the video tool', () => {
  it('is one tool with the subcommands join_clips, ffmpeg, ffprobe, and the aliases cuts, sync, and title', () => {
    expect(VIDEO_TOOL_DEFINITION.name).toBe('video')
    expect(VIDEO_TOOL.subcommands.map(({ name, parameters }) => [name, parameters.map((parameter) => parameter.name)])).toStrictEqual([
      ['join_clips', ['clips', 'is_intermediate', 'timeout_seconds']],
      ['ffmpeg', ['arguments', 'fonts', 'text_files', 'save_to', 'is_intermediate', 'timeout_seconds']],
      ['ffprobe', ['arguments']],
      ['cuts', ['clips', 'threshold', 'save_to']],
      ['sync', ['edit', 'song', 'offset', 'max_lag', 'threshold', 'tolerance', 'save_to']],
      ['title', ['text', 'subtitle', 'font', 'width', 'height', 'fps', 'duration', 'fill', 'outline', 'glow', 'position', 'entrance', 'exit', 'glint']],
    ])
  })

  // A model asked which fonts it has answers from the tools array alone.
  it('names each shipped font family and its scripts in the tools array, with no help call', () => {
    for (const { family, scripts } of SHIPPED_FONTS) {
      expect(VIDEO_TOOL_DEFINITION.description).toContain(`"${family}"`)
      expect(VIDEO_TOOL_DEFINITION.description).toContain(scripts)
    }
  })

  it('runs a job for the time that its help states when a call gives none', () => {
    expect(ffmpegCall({ arguments: '-i @c out.mp4' }, videoContext(CONVERSATION)).timeoutMs).toBe(DEFAULT_VIDEO_TIMEOUT_SECONDS * 1000)
    expect(joinClipsCall({ clips: '@c @d' }, CONVERSATION).timeoutMs).toBe(DEFAULT_VIDEO_TIMEOUT_SECONDS * 1000)
    expect(subcommand('ffmpeg').parameters.at(-1)?.description).toContain(`${DEFAULT_VIDEO_TIMEOUT_SECONDS} (10 minutes)`)
  })

  it('accepts every example of its own help', () => {
    // An example that needs fonts, text files, or a folder to save to
    // tells them in its label, as `with "<files>" in `fonts``, `and <JSON>
    // in `text_files``, and `with "<folder>" in `save_to``. The arguments
    // start after the label: after the last "`: " of a label that names a
    // parameter, as a text in the label can hold ": ".
    const examples = subcommand('ffmpeg').description.split('\n')
      .filter((line) => line.startsWith('- '))
      .map((line): ToolArguments => {
        const fonts = /with "([^"]+)" in `fonts`/.exec(line)?.[1]
        const textFiles = / and (\{.*\}) in `text_files`/.exec(line)?.[1]
        const saveTo = /with "([^"]+)" in `save_to`/.exec(line)?.[1]
        const start = line.includes('`: ') ? line.lastIndexOf('`: ') + 3 : line.indexOf(': ') + 2
        return {
          arguments: line.slice(start),
          ...(fonts === undefined ? {} : { fonts }),
          ...(textFiles === undefined ? {} : { text_files: textFiles }),
          ...(saveTo === undefined ? {} : { save_to: saveTo }),
        }
      })

    // The fonts example names the font @g of the conversation.
    const context = videoContext(FONT_CONVERSATION)
    expect(examples).toHaveLength(23)
    expect(ffmpegWords(String(examples[0].arguments))).toStrictEqual(['-i', 'c.webm', '-i', 'b.wav', '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'aac', '-shortest', 'out.mp4'])
    // The filter graph of the mix is one word, without its quotes.
    expect(ffmpegWords(String(examples[7].arguments))).toContain('[1:a]volume=0.25[music];[0:a][music]amix=inputs=2:duration=first:normalize=0[a]')
    expect(ffmpegCall(examples[9], context).fonts).toStrictEqual([{ kind: 'shipped', file: 'NotoSans-Bold.ttf' }])
    expect(ffmpegCall(examples[10], context).fonts).toStrictEqual([{ kind: 'asset', id: 'g', file: 'g.ttf', path: FOCO.src }])
    expect(ffmpegCall(examples[11], context)).toMatchObject({
      fonts: [{ kind: 'shipped', file: 'NotoSans-Regular.ttf' }],
      textFiles: [{ name: 'words.srt', text: '1\n00:00:00,000 --> 00:00:02,500\nNight: Drive\n' }],
    })
    expect(ffmpegCall(examples[12], context).saveTo?.virtual).toBe('/work/frames')
    expect(ffmpegCall(examples[13], context).workInputs.map(({ name }) => name)).toStrictEqual(['work/parts/scene.mp4', 'work/parts/voice.wav'])
    expect(ffmpegCall(examples[14], context).saveTo?.virtual).toBe('/work/seg')
    expect(ffmpegCall(examples[15], context).workInputs.map(({ name }) => name)).toStrictEqual(['work/seg/s1.mov', 'work/seg/s2.mov'])
    expect(ffmpegCall(examples[16], context).fonts).toStrictEqual([{ kind: 'shipped', file: 'NotoSans-Bold.ttf' }])
    expect(ffmpegCall(examples[18], context).nullOutput).toBe(true)
    expect(ffmpegWords(String(examples[20].arguments))).toStrictEqual(['-i', 'b.wav', '-af', 'rubberband=tempo=0.8:pitch=1.189:formant=preserved:pitchq=quality', 'voice.wav'])
    expect(ffmpegCall(examples[21], context)).toMatchObject({ nullOutput: true, saveTo: { virtual: '/work/stab' } })
    // Pass 2 reads the file of pass 1 from a copy at the path of the filter.
    const stable = ffmpegCall(examples[22], context)
    expect(stable.workInputs.map(({ name }) => name)).toStrictEqual(['work/stab/transforms.trf'])
    expect(stable.args).toContain('vidstabtransform=input=work/stab/transforms.trf,unsharp=5:5:0.8:3:3:0.4')
    for (const example of examples) expect(() => ffmpegCall(example, context), String(example.arguments)).not.toThrow()
    expect(() => ffmpegCall(subcommand('ffmpeg').example as ToolArguments, context)).not.toThrow()
    expect(() => ffprobeCall(subcommand('ffprobe').example as ToolArguments, context)).not.toThrow()
    expect(() => joinClipsCall(subcommand('join_clips').example as ToolArguments, CONVERSATION)).not.toThrow()
  })
})

describe('ffmpegCommand', () => {
  it('gives the whole command line of the call as the model wrote it, with its names and paths, and its lines', () => {
    const args = ['-i @a -i /work/logo.png', '-filter_complex "[0:v][1:v] overlay=10:10"', `-metadata comment="${'long '.repeat(60)}" /work/out.mp4`].join('\n')
    expect(ffmpegCommand({ arguments: args })).toStrictEqual({ kind: 'command line', text: `ffmpeg ${args}` })
  })
})

describe('commandLineWords', () => {
  it('splits at white space and keeps a quoted word whole, without its quotes', () => {
    expect(commandLineWords(' -i  x.mp4\n-vf "scale=640:-2, fps=5" -metadata title=\'My clip\' out.mp4 ', 'ffmpeg')).toStrictEqual([
      '-i', 'x.mp4', '-vf', 'scale=640:-2, fps=5', '-metadata', 'title=My clip', 'out.mp4',
    ])
  })

  it('keeps the single quotes of a word in double quotes, for a filter value', () => {
    expect(commandLineWords('-vf "select=\'eq(n,0)\'" x.jpg', 'ffmpeg')).toStrictEqual(['-vf', 'select=\'eq(n,0)\'', 'x.jpg'])
  })

  it('takes \\" in double quotes as a double quote, and leaves every other backslash', () => {
    expect(commandLineWords('-metadata "title=a \\"b\\" c" a\\ b \'c\\"d\'', 'ffmpeg')).toStrictEqual(['-metadata', 'title=a "b" c', 'a\\', 'b', 'c\\"d'])
  })

  it('keeps an empty quoted word', () => {
    expect(commandLineWords('-metadata "" x', 'ffmpeg')).toStrictEqual(['-metadata', '', 'x'])
  })

  it('drops the name of the program at the start', () => {
    expect(commandLineWords('ffmpeg -i x.mp4', 'ffmpeg')).toStrictEqual(['-i', 'x.mp4'])
    expect(commandLineWords('ffprobe x.mp4', 'ffprobe')).toStrictEqual(['x.mp4'])
  })

  it('refuses the name of the other program, and points to its subcommand', () => {
    expect(refusal(() => commandLineWords('ffprobe -show_format x.mp4', 'ffmpeg'))).toContain('Call the ffprobe subcommand of the video tool')
    expect(refusal(() => commandLineWords('ffmpeg -i x.mp4 y.mp4', 'ffprobe'))).toContain('Call the ffmpeg subcommand of the video tool')
  })

  it.each([['-i "x.mp4 out.mp4', 'double quote'], ['-metadata title=\'My clip out.mp4', 'single quote']])('refuses %j, whose quote does not close', (text, quote) => {
    expect(refusal(() => commandLineWords(text, 'ffmpeg'))).toContain(`a ${quote} that does not close`)
  })

  it.each(['', ' \n', 'ffmpeg'])('refuses the blank text %j', (text) => {
    expect(refusal(() => commandLineWords(text, 'ffmpeg'))).toContain('`arguments` is blank')
  })

  it.each(['&&', '||', '|', ';', '&', '>', '2>&1', '>log.txt', '<in.txt'])('refuses the shell word %j', (word) => {
    const text = refusal(() => commandLineWords(`-i x.mp4 out.mp4 ${word} out.txt`, 'ffmpeg'))

    expect(text).toContain(JSON.stringify(word))
    expect(text).toContain('with no shell')
  })

  it('takes a shell char inside a word as text of the program', () => {
    expect(commandLineWords('-af "pan=stereo|c0<c0+c2|c1<c1+c3" out.wav', 'ffmpeg')).toStrictEqual(['-af', 'pan=stereo|c0<c0+c2|c1<c1+c3', 'out.wav'])
  })
})

describe('ffmpegCall', () => {
  it('puts the arguments of Dez first, and the name of each copy in place of its @id', () => {
    const call = ffmpegCall({ arguments: '-i @c -i @b -map 0:v -map 1:a out.mp4' }, videoContext(CONVERSATION))

    expect(call.args).toStrictEqual(['-nostdin', '-hide_banner', '-v', 'warning', '-stats', '-i', 'c.webm', '-i', 'b.wav', '-map', '0:v', '-map', '1:a', 'out.mp4'])
    expect(call.inputs).toStrictEqual([
      { kind: 'video', id: 'c', name: 'c.webm', clip: { kind: 'video', id: 'c', type: 'video/webm', src: FILM.src, url: null, expires: null, fetchUrl: null, fetchExpires: null } },
      { kind: 'audio', id: 'b', name: 'b.wav', clip: { kind: 'audio', id: 'b', type: 'audio/wav', src: SONG.src, url: null, expires: null, fetchUrl: null, fetchExpires: null } },
    ])
    expect(call.nullOutput).toBe(false)
  })

  it('gives an input that the arguments name more than once as one file, also inside a word', () => {
    const call = ffmpegCall({ arguments: '-i @c -filter_complex "movie=@d[logo];[0:v][logo]overlay,movie=@c[x]" -i @d out.mp4' }, videoContext(CONVERSATION))

    expect(call.args.slice(FFMPEG_FIXED_ARGS.length)).toStrictEqual(['-i', 'c.webm', '-filter_complex', 'movie=d.webm[logo];[0:v][logo]overlay,movie=c.webm[x]', '-i', 'd.webm', 'out.mp4'])
    expect(call.inputs.map(({ id }) => id)).toStrictEqual(['c', 'd'])
  })

  it('names a clip by its media type, and a clip of an unknown type as .bin', () => {
    const odd = mediaTagText({ kind: 'video', id: 'a', type: 'video/x-matroska', src: null, url: 'https://clips.example/one', expires: null, fetchUrl: null, fetchExpires: null, other: [] })

    expect(ffmpegCall({ arguments: '-i @d out.mp4' }, videoContext(CONVERSATION)).inputs[0].name).toBe('d.webm')
    expect(ffmpegCall({ arguments: '-i @a out.mp4' }, videoContext([reply('a1', odd)])).inputs[0].name).toBe('a.bin')
  })

  it('gives a JPEG or PNG image as its file, and an SVG image as a JPEG copy', () => {
    const { inputs } = ffmpegCall({ arguments: '-i @a -i @e -i @f out.mp4' }, videoContext(CONVERSATION))

    expect(inputs).toStrictEqual([
      { kind: 'image', id: 'a', name: 'a.jpg', path: RED, jpegCopy: false },
      { kind: 'image', id: 'e', name: 'e.png', path: SKY, jpegCopy: false },
      { kind: 'image', id: 'f', name: 'f.jpg', path: PLAN, jpegCopy: true },
    ])
    expect(videoInputsText({ inputs })).toBe('The inputs of the run: the image @a as a.jpg, the image @e as e.png, the image @f as f.jpg (a JPEG copy, with white in place of transparent pixels).')
  })

  it('tells that a run has no input', () => {
    const { inputs } = ffmpegCall({ arguments: '-f lavfi -i sine=frequency=440:duration=1 tone.wav' }, videoContext(CONVERSATION))

    expect(videoInputsText({ inputs })).toBe('The run has no input image and no input clip.')
  })

  it('gives the fonts of the call to the run, and names them with the inputs', () => {
    const call = ffmpegCall({ arguments: '-i @c -vf "drawtext=fontfile=\'fonts/NotoSansArabic-Regular.ttf\':text=\'a, b\'" out.mp4', fonts: 'NotoSans-Bold.ttf NotoSansArabic-Regular.ttf' }, videoContext(CONVERSATION))

    expect(call.fonts).toStrictEqual([{ kind: 'shipped', file: 'NotoSans-Bold.ttf' }, { kind: 'shipped', file: 'NotoSansArabic-Regular.ttf' }])
    expect(call.args.at(-2)).toBe('drawtext=fontfile=\'fonts/NotoSansArabic-Regular.ttf\':text=\'a, b\'')
    expect(videoInputsText(call)).toContain('NotoSans-Bold.ttf, NotoSansArabic-Regular.ttf')
    expect(refusal(() => ffmpegCall({ arguments: '-i @c out.mp4', fonts: 'Arial.ttf' }, videoContext(CONVERSATION)))).toContain('Dez started no job.')
  })

  // A font of the user is a data file of /work; its copy in the fonts folder
  // keeps its name.
  it('gives a font file of /work to the run as a copy in its fonts folder, which a filter names', () => {
    const call = ffmpegCall({
      arguments: '-i @c -vf "drawtext=fontfile=fonts/data-2.otf:text=Hi,drawtext=fontfile=fonts/NotoSans-Bold.ttf:text=Yo" out.mp4',
      fonts: '/work/data-2.otf NotoSans-Bold.ttf',
    }, videoContext(CONVERSATION))

    expect(call.fonts).toStrictEqual([
      { kind: 'work', file: 'data-2.otf', path: expect.objectContaining({ virtual: '/work/data-2.otf', file: `work/${CONVERSATION_ID}/data-2.otf` }) },
      { kind: 'shipped', file: 'NotoSans-Bold.ttf' },
    ])
    expect(call.workInputs).toStrictEqual([])
    expect(videoInputsText(call)).toContain('The fonts of the run, in its fonts folder: /work/data-2.otf as data-2.otf, NotoSans-Bold.ttf.')
    expect(refusal(() => ffmpegCall({ arguments: '-i @c -vf drawtext=fontfile=fonts/data-3.otf:text=Hi out.mp4', fonts: '/work/data-2.otf' }, videoContext(CONVERSATION))))
      .toContain('it names "data-3.otf" in the fonts folder, and no font of `fonts` has that name')
  })

  // The copy of a font of the conversation has the name <id>.<ext>.
  it('gives a font of the conversation to the run by its id, which a filter names by its copy', () => {
    const call = ffmpegCall({ arguments: '-i @c -vf drawtext=fontfile=fonts/g.ttf:text=Hi out.mp4', fonts: '@g' }, videoContext(FONT_CONVERSATION))

    expect(call.fonts).toStrictEqual([{ kind: 'asset', id: 'g', file: 'g.ttf', path: FOCO.src }])
    expect(call.inputs.map(({ id }) => id)).toStrictEqual(['c'])
    expect(videoInputsText(call)).toContain('The fonts of the run, in its fonts folder: the font @g as g.ttf.')
    expect(videoInputsText(call)).not.toContain('/home')
  })

  it('refuses a font id in `arguments`, and tells to name it in `fonts`', () => {
    const message = refusal(() => ffmpegCall({ arguments: '-i @c -vf drawtext=fontfile=@g:text=Hi out.mp4' }, videoContext(FONT_CONVERSATION)))

    expect(message).toContain('`arguments` names the font @g of this conversation, but a font is no input')
    expect(message).toContain('Name it in `fonts`, as "@g"')
    expect(message).toContain('drawtext=fontfile=fonts/g.ttf')
    expect(message).toContain('Dez started no job.')
  })

  it('gives the text files of the call to the run, and names them after the inputs and the fonts', () => {
    const call = ffmpegCall({
      arguments: '-i @c -vf "drawtext=fontfile=fonts/NotoSans-Bold.ttf:textfile=title.txt:expansion=none,subtitles=words.srt:fontsdir=fonts" out.mp4',
      fonts: 'NotoSans-Bold.ttf',
      text_files: '{"title.txt": "Night: Drive, 100%", "words.srt": "1\\n00:00:00,000 --> 00:00:02,000\\nHi\\n"}',
    }, videoContext(CONVERSATION))

    expect(call.textFiles).toStrictEqual([{ name: 'title.txt', text: 'Night: Drive, 100%' }, { name: 'words.srt', text: '1\n00:00:00,000 --> 00:00:02,000\nHi\n' }])
    expect(videoInputsText(call)).toBe('The inputs of the run: the video clip @c as c.webm. '
      + 'The fonts of the run, in its fonts folder: NotoSans-Bold.ttf. The text files of the run, in its run folder: title.txt, words.srt.')
    expect(refusal(() => ffmpegCall({ arguments: '-i @c out.mp4', text_files: '{"../x.txt": "x"}' }, videoContext(CONVERSATION)))).toContain('Dez started no job.')
  })

  it('refuses a font that ffprobe names: only an ffmpeg run gets fonts', () => {
    const message = refusal(() => ffprobeCall({ arguments: '-show_format fonts/NotoSans-Bold.ttf' }, videoContext(CONVERSATION)))

    expect(message).toContain('the `fonts` parameter of the ffmpeg subcommand')
    expect(message).toContain('Dez did not run ffprobe.')
  })

  it('knows a run with the null format', () => {
    expect(ffmpegCall({ arguments: '-v info -i @b -af volumedetect -f null -' }, videoContext(CONVERSATION)).nullOutput).toBe(true)
    expect(ffmpegCall({ arguments: '-i @b -af volumedetect -f:a null -' }, videoContext(CONVERSATION)).nullOutput).toBe(true)
  })

  it('takes a time limit of the call', () => {
    expect(ffmpegCall({ arguments: '-i @c out.mp4', timeout_seconds: 30 }, videoContext(CONVERSATION)).timeoutMs).toBe(30_000)
    expect(refusal(() => ffmpegCall({ arguments: '-i @c out.mp4', timeout_seconds: 5 }, videoContext(CONVERSATION)))).toContain('10 to 3600')
  })

  it.each([
    '-i @c -vf scale=iw/2:ih/2 out.mp4',
    '-i @c -vf "scale=iw / 2:ih / 2" out.mp4',
    '-i @c -r 30000/1001 -aspect 16/9 out.mp4',
    '-i @c -vf "pad=1280:720:(ow-iw)/2:(oh-ih)/2,setpts=PTS/2" ./out.mp4',
    '-i @c -force_key_frames "expr:gte(t,n_forced*2)" out.mp4',
    '-ss 00:00:05 -i @c -map 0:v -c:v libx264 out.mp4',
    '-i @c -codec:data copy out.mov',
    '-i @c -vf "fade=t=in:st=0:d=1" out.mp4',
    '-f lavfi -i "color=c=black:s=1280x720:d=5" out.mp4',
    '-i @b -af aresample=async=1 out.wav',
    '-rtsp_transport tcp -i @c out.mp4',
    '-i @c -i @d -filter_complex "[0:v][1:v]concat=n=2:v=1:a=0[v]" -map "[v]" out.mp4',
    '-i @c -i @d -filter_complex "xfade=transition=fade:duration=1:offset=4" out.mp4',
    '-f concat -i list.txt -c copy out.mp4',
    '-i @c -movflags +faststart out.mp4',
    '-i @c -f segment -segment_time 5 -reset_timestamps 1 part%03d.mp4',
    '-f lavfi -i "amovie=@b:wav:si=0" out.wav',
    '-i @c -metadata artist="Jack White" -metadata title=wait... out.mp4',
    '-i @c -c:v h264_v4l2m2m out.mp4',
    '-i @c -vf "select=\'eq(n,0)\'" -frames:v 1 frame.jpg',
    '-y -i @c -f null -',
    '-i @b -af volumedetect -f:a null -',
    '-i @c frame_%03d.jpg',
    '-i @b -af "asendcmd=c=\'2 volume volume 0.5\',volume=1" out.wav',
  ])('runs %j', (text) => {
    expect(() => ffmpegCall({ arguments: text }, videoContext(CONVERSATION))).not.toThrow()
  })

  it.each([
    ['-i /etc/passwd out.mp4', '/etc/passwd', 'an absolute path'],
    ['-i @c /tmp/out.mp4', '/tmp/out.mp4', 'an absolute path'],
    ['-i @c -vf movie=/etc/x.mp4 out.mp4', 'movie=/etc/x.mp4', 'an absolute path'],
    ['-i @c -vf "movie=\'/etc/x.mp4\'" out.mp4', 'movie=\'/etc/x.mp4\'', 'an absolute path'],
    ['-i @c -vf "scale=iw /2:-2" out.mp4', 'scale=iw /2:-2', 'with no space before the "/"'],
    ['-i @c -f null /dev/null', '/dev/null', 'end the arguments with -f null -'],
    ['-i ../x.mp4 out.mp4', '../x.mp4', 'a parent folder'],
    ['-i @c sub/../../out.mp4', 'sub/../../out.mp4', 'a parent folder'],
    ['-i .. out.mp4', '..', 'a parent folder'],
    ['-i ~/x.mp4 out.mp4', '~/x.mp4', 'it holds "~"'],
    ['-i https://example.com/x.mp4 out.mp4', 'https://example.com/x.mp4', 'it holds a URL'],
    ['-i http:example.com/x.mp4 out.mp4', 'http:example.com/x.mp4', 'the protocol form "http"'],
    ['-i "ht\'t\'p:example.com/x.mp4" out.mp4', 'ht\'t\'p:example.com/x.mp4', 'the protocol form "http"'],
    ['-i file:@c out.mp4', 'file:@c', 'the protocol form "file"'],
    ['-i FILE:x.mp4 out.mp4', 'FILE:x.mp4', 'the protocol form "file"'],
    ['-i "concat:@c|@d" -c copy out.mp4', 'concat:@c|@d', 'use the join_clips subcommand or the concat filter'],
    ['-i crypto+file:x.mp4 out.mp4', 'crypto+file:x.mp4', 'the protocol form "crypto"'],
    ['-i subfile,,start,0,end,9,,:@c out.mp4', 'subfile,,start,0,end,9,,:@c', 'the protocol form "subfile"'],
    ['-cache_dir cache -i shared:@c out.mp4', 'shared:@c', 'the protocol form "shared"'],
    ['-i @c -f mpegts pipe:1', 'pipe:1', 'the protocol form "pipe"'],
    ['-i @c -vf movie=tcp:host:9 out.mp4', 'movie=tcp:host:9', 'the protocol form "tcp"'],
    ['-i @c -f mpegts -', '-', 'the standard input or output'],
    ['-i - out.mp4', '-', 'the standard input or output'],
    ['-f alsa -i default out.wav', 'alsa', 'the device alsa'],
    ['-f AVFoundation -i 0:0 out.mp4', 'AVFoundation', 'the device avfoundation'],
    ['-f lavfi -i amovie=default:f=pulse out.wav', 'amovie=default:f=pulse', 'the device pulse'],
    ['-i @c -f tee "[f=alsa]default|out.mp4"', '[f=alsa]default|out.mp4', 'the device alsa'],
    ['-f:v fbdev -i "" out.mp4', 'fbdev', 'the device fbdev'],
    ['-f lavfi -i "amovie=default:pulse" out.wav', 'amovie=default:pulse', 'the device pulse'],
    ['-f lavfi -i "movie=\'0,1\':AVFoundation" out.mp4', 'movie=\'0,1\':AVFoundation', 'the device avfoundation'],
    ['-f concat -safe 0 -i list.txt out.mp4', '-safe', 'the option safe'],
    ['-protocol_whitelist file,crypto -i @c out.mp4', '-protocol_whitelist', 'the option protocol_whitelist'],
    ['-i @c -filter_complex_script graph.txt out.mp4', '-filter_complex_script', 'the option filter_complex_script'],
    ['-i @c -filter_script:v graph.txt out.mp4', '-filter_script:v', 'the option filter_script'],
    ['-dump_attachment:t "" -i @c', '-dump_attachment:t', 'the option dump_attachment'],
    ['-f lavfi -i movie=list.txt:format_opts=safe=0:f=concat out.mp4', 'movie=list.txt:format_opts=safe=0:f=concat', 'the option safe'],
    ['-f lavfi -graph_file @c -i x out.wav', '-graph_file', 'the option graph_file'],
    ['-i @c -hls_key_info_file @d out.mp4', '-hls_key_info_file', 'the option hls_key_info_file'],
    ['-f hls -i @c -c copy out.mkv', 'hls', 'the hls format or an .m3u8 or .m3u file'],
    ['-f HLS -i @c -i @d out.mkv', 'HLS', 'the hls format or an .m3u8 or .m3u file'],
    ['-i @c -f hls -hls_flags delete_segments+append_list @c', 'hls', 'the hls format or an .m3u8 or .m3u file'],
    ['-i @c -map 0 -f fifo -fifo_format hls -format_opts hls_flags=delete_segments+append_list @c', 'hls', 'the hls format or an .m3u8 or .m3u file'],
    ['-i @c -map 0 -f tee "[f=fifo:fifo_format=hls]@c"', '[f=fifo:fifo_format=hls]@c', 'the hls format or an .m3u8 or .m3u file'],
    ['-i @c -hls_flags delete_segments+append_list out.m3u8', 'out.m3u8', 'the hls format or an .m3u8 or .m3u file'],
    // The probe of the hls demuxer takes a playlist whose name ends in .m3u.
    ['-i list.m3u out.mp4', 'list.m3u', 'the hls format or an .m3u8 or .m3u file'],
    ['-f lavfi -i "amovie=@c:f=hls" out.wav', 'amovie=@c:f=hls', 'the hls format or an .m3u8 or .m3u file'],
    ['-f lavfi -i "movie=@c:format_name=h\'l\'s" out.mp4', 'movie=@c:format_name=h\'l\'s', 'the hls format or an .m3u8 or .m3u file'],
    ['-f:v hls -i @c -c copy out.mkv', 'hls', 'the hls format or an .m3u8 or .m3u file'],
    ['-f lavfi -i "amovie=@c:hls" out.wav', 'amovie=@c:hls', 'the hls format or an .m3u8 or .m3u file'],
    ['-f lavfi -i "amovie = @c : hls " out.wav', 'amovie = @c : hls ', 'the hls format or an .m3u8 or .m3u file'],
    ['-f lavfi -i "amovie@q=@c:hls" out.wav', 'amovie@q=@c:hls', 'the hls format or an .m3u8 or .m3u file'],
    ['-f lavfi -i "amovie=x y=z:hls" out.wav', 'amovie=x y=z:hls', 'the hls format or an .m3u8 or .m3u file'],
    ['-f lavfi -i "amo\'v\'ie@\'x,y\'=@c:hls" out.wav', 'amo\'v\'ie@\'x,y\'=@c:hls', 'the hls format or an .m3u8 or .m3u file'],
    ['-/filter_complex graph.txt -i @c out.mp4', '-/filter_complex', 'reads its value from a file'],
    ['-i @c -vf "drawbox=x=10\\:y=2" out.mp4', 'drawbox=x=10\\:y=2', 'a backslash'],
    // The font checks read the forms of the word that ffmpeg reads.
    ['-i @c -vf "drawtext=fontfile=\'fonts/NotoSans-Bold.ttf\':text=Hi" out.mp4', 'drawtext=fontfile=\'fonts/NotoSans-Bold.ttf\':text=Hi', 'Add it to the `fonts` parameter'],
    ['-i @c -vf "drawtext=f\'o\'ntfile=Arial.ttf" out.mp4', 'drawtext=f\'o\'ntfile=Arial.ttf', 'Give the font as fontfile=fonts/<file>'],
    ['-i @c -vf "drawtext@\'a,b\'=Arial.ttf" out.mp4', 'drawtext@\'a,b\'=Arial.ttf', 'Give the font as fontfile=fonts/<file>'],
    ['-i @c -vf "subtitles=@c:fontsdir=\'.\'" out.mp4', 'subtitles=@c:fontsdir=\'.\'', 'give fontsdir=fonts'],
    // The file options of the text filters (drawtext, subtitles, ass).
    ['-i @c -vf "drawtext=fontfile=/usr/share/fonts/x.ttf:text=Hi" out.mp4', 'drawtext=fontfile=/usr/share/fonts/x.ttf:text=Hi', 'an absolute path'],
    ['-i @c -vf "drawtext=fontfile=\'/usr/share/fonts/x.ttf\':text=Hi" out.mp4', 'drawtext=fontfile=\'/usr/share/fonts/x.ttf\':text=Hi', 'an absolute path'],
    ['-i @c -vf "drawtext=fontfile=../x.ttf:text=Hi" out.mp4', 'drawtext=fontfile=../x.ttf:text=Hi', 'a parent folder'],
    ['-i @c -vf "drawtext=fontfile=~/x.ttf:text=Hi" out.mp4', 'drawtext=fontfile=~/x.ttf:text=Hi', 'it holds "~"'],
    ['-i @c -vf "drawtext=fontfile=fonts//etc/x.ttf:text=Hi" out.mp4', 'drawtext=fontfile=fonts//etc/x.ttf:text=Hi', 'an absolute path'],
    ['-i @c -vf "drawtext=fontfile=fonts/NotoSans-Bold.ttf:textfile=/etc/passwd" out.mp4', 'drawtext=fontfile=fonts/NotoSans-Bold.ttf:textfile=/etc/passwd', 'an absolute path'],
    ['-i @c -vf "subtitles=words.srt:fontsdir=/" out.mp4', 'subtitles=words.srt:fontsdir=/', 'give fontsdir=fonts'],
    ['-i @c -vf subtitles=/tmp/x.srt out.mp4', 'subtitles=/tmp/x.srt', 'an absolute path'],
    ['-i @c -vf "subtitles=filename=http://example.com/x.srt" out.mp4', 'subtitles=filename=http://example.com/x.srt', 'it holds a URL'],
    ['-i @c -vf "subtitles=\'file:x.srt\'" out.mp4', 'subtitles=\'file:x.srt\'', 'the protocol form "file"'],
    ['-i @c -vf ass=f=file:x.ass out.mp4', 'ass=f=file:x.ass', 'the protocol form "file"'],
    // A commands file of sendcmd: a command can set a path option of a
    // filter (`curves plot` writes a file). The graph parser drops the
    // quotes, so the last one sets the key f.
    ['-i @c -vf "sendcmd=f=cmds.txt,curves" out.mp4', 'sendcmd=f=cmds.txt,curves', 'it gives sendcmd a commands file'],
    ['-i @b -af "asendcmd=filename=cmds.txt,volume" out.wav', 'asendcmd=filename=cmds.txt,volume', 'it gives asendcmd a commands file'],
    ['-i @c -vf "sendcmd@\'x,y\'=\'f=cmds.txt\',curves" out.mp4', 'sendcmd@\'x,y\'=\'f=cmds.txt\',curves', 'it gives sendcmd a commands file'],
    // The graph parser ends a filter name only at `=,;[`, so a `]` stays in
    // the instance name.
    ['-i @c -vf "sendcmd@x]y=f=cmds.txt,curves" out.mp4', 'sendcmd@x]y=f=cmds.txt,curves', 'it gives sendcmd a commands file'],
  ])('refuses %j', (text, word, cause) => {
    const message = refusal(() => ffmpegCall({ arguments: text }, videoContext(CONVERSATION)))

    expect(message).toContain(`Dez refuses ${JSON.stringify(word)} in \`arguments\``)
    expect(message).toContain(cause)
    expect(message).toContain('Dez started no job.')
  })

  it('does not take the id of an input for a protocol or a device', () => {
    // Ids that a hand edit gave: `fd` is a protocol, and `oss` a device.
    const sections = [reply('a1', [
      mediaTagText({ ...SONG, id: 'fd' }),
      mediaTagText({ ...SONG, id: 'oss' }),
    ].join('\n'))]

    expect(ffmpegWords('-f lavfi -i "amovie=@fd:loop=0,amovie=f=@oss" out.wav', sections)).toStrictEqual(['-f', 'lavfi', '-i', 'amovie=fd.wav:loop=0,amovie=f=oss.wav', 'out.wav'])
  })

  it('refuses an @id that names nothing, and lists the images and the clips by their ids only', () => {
    const message = refusal(() => ffmpegCall({ arguments: '-i @z out.mp4' }, videoContext(CONVERSATION)))

    expect(message).toContain('@z names no image and no clip of this conversation')
    expect(message).toContain('Dez started no job.')
    expect(message).toContain('the image @a, the image @e, the image @f, the audio clip @b, the video clip @c, the video clip @d')
    expect(message).not.toContain('/home')
  })

  it('takes a long @ word as text', () => {
    expect(ffmpegWords('-i @c -metadata artist=@someone out.mp4')).toStrictEqual(['-i', 'c.webm', '-metadata', 'artist=@someone', 'out.mp4'])
  })

  it('refuses a bad argument before an unknown id', () => {
    expect(refusal(() => ffmpegCall({ arguments: '-i @z /etc/out.mp4' }, videoContext(CONVERSATION)))).toContain('an absolute path')
  })

  it('copies each file of /work that the arguments name, once, at its path below work/', () => {
    const call = ffmpegCall({
      arguments: '-i /work/clips/a.mp4 -i @b -i /work/clips/a.mp4 -filter_complex "movie=/work/logo.png[l];[0:v][l]overlay" out.mp4',
    }, videoContext(CONVERSATION))

    expect(call.args.slice(FFMPEG_FIXED_ARGS.length)).toStrictEqual([
      '-i', 'work/clips/a.mp4', '-i', 'b.wav', '-i', 'work/clips/a.mp4', '-filter_complex', 'movie=work/logo.png[l];[0:v][l]overlay', 'out.mp4',
    ])
    expect(call.workInputs).toStrictEqual([
      { virtual: '/work/clips/a.mp4', name: 'work/clips/a.mp4', file: `work/${CONVERSATION_ID}/clips/a.mp4` },
      { virtual: '/work/logo.png', name: 'work/logo.png', file: `work/${CONVERSATION_ID}/logo.png` },
    ])
    expect(call.inputs.map(({ id }) => id)).toStrictEqual(['b'])
    expect(videoInputsText(call)).toBe('The inputs of the run: the audio clip @b as b.wav, /work/clips/a.mp4 as work/clips/a.mp4, /work/logo.png as work/logo.png.')
  })

  it('copies a file of /work once when the arguments name it with and without a / at its end', () => {
    const call = ffmpegCall({ arguments: '-i /work/a.mp4 -i /work/a.mp4/ out.mp4' }, videoContext(CONVERSATION))

    expect(call.args.slice(FFMPEG_FIXED_ARGS.length)).toStrictEqual(['-i', 'work/a.mp4', '-i', 'work/a.mp4', 'out.mp4'])
    expect(call.workInputs).toStrictEqual([{ virtual: '/work/a.mp4', name: 'work/a.mp4', file: `work/${CONVERSATION_ID}/a.mp4` }])
  })

  it.each([
    ['-i /work out.mp4', 'the work folder itself'],
    ['-i /work/ out.mp4', 'the work folder itself'],
    ['-i /work/../apps/x/a.mp4 out.mp4', 'holds ".."'],
    ['-i /work/a(1).mp4 out.mp4', 'holds the name "a(1).mp4"'],
    ['-i /work/f%03d.png out.mp4', 'a pattern of file names'],
    ['-i /work/hls/list.m3u8 out.mp4', 'an HLS playlist'],
    ['-i /work/LIST.M3U out.mp4', 'an HLS playlist'],
    ['-i /workshop/a.mp4 out.mp4', 'an absolute path'],
  ])('refuses the path of %j', (text, cause) => {
    const message = refusal(() => ffmpegCall({ arguments: text }, videoContext(CONVERSATION)))

    expect(message).toContain(cause)
    expect(message).toContain('Dez started no job.')
  })

  it('refuses a path of /work in a conversation that has no work folder', () => {
    const message = refusal(() => ffmpegCall({ arguments: '-i /work/a.mp4 out.mp4' }, { sections: CONVERSATION, conversationId: '../x' }))

    expect(message).toContain('This conversation has no /work folder')
    expect(message).toContain('This is a fault of Dez')
  })

  it('takes save_to as a folder of /work', () => {
    const save = (saveTo: string) => ffmpegCall({ arguments: '-i @c -vf fps=1 f%04d.png', save_to: saveTo }, videoContext(CONVERSATION)).saveTo

    expect(save('/work/frames/')).toMatchObject({ virtual: '/work/frames', file: `work/${CONVERSATION_ID}/frames` })
    expect(save(' /work ')).toMatchObject({ virtual: '/work', file: `work/${CONVERSATION_ID}` })
    expect(save('')).toBeNull()
    expect(ffmpegCall({ arguments: '-i @c out.mp4' }, videoContext(CONVERSATION)).saveTo).toBeNull()
  })

  it.each([
    ['/apps/x', 'which is no folder of /work/'],
    ['frames', 'which is no folder of /work/'],
    ['/work/../apps', 'holds ".."'],
    ['/work/home/frames', 'holds the name "home"'],
    ['/work/frames/f1.png', 'looks like the name of a file'],
    ['/work/out.MP4', 'looks like the name of a file'],
    ['/work/compaction-history', 'holds the text of this conversation before each of its compactions, and this subcommand saves no file there.'],
    ['/work/compaction-history/frames/', 'holds the text of this conversation before each of its compactions, and this subcommand saves no file there.'],
    // The default macOS file system ignores case: the same folder there.
    ['/work/Compaction-History/frames', 'holds the text of this conversation before each of its compactions, and this subcommand saves no file there.'],
  ])('refuses the save_to %j', (saveTo, cause) => {
    const message = refusal(() => ffmpegCall({ arguments: '-i @c -vf fps=1 f%04d.png', save_to: saveTo }, videoContext(CONVERSATION)))

    expect(message).toContain(cause)
    expect(message).toContain('Dez started no job.')
  })
})

describe('ffprobeCall', () => {
  it('puts its own arguments first, and has the rules of an ffmpeg call', () => {
    expect(ffprobeCall({ arguments: 'ffprobe -v error -show_format -of json @c /work/a.mp4' }, videoContext(CONVERSATION))).toStrictEqual({
      args: ['-hide_banner', '-v', 'error', '-show_format', '-of', 'json', 'c.webm', 'work/a.mp4'],
      inputs: [{ kind: 'video', id: 'c', name: 'c.webm', clip: { kind: 'video', id: 'c', type: 'video/webm', src: FILM.src, url: null, expires: null, fetchUrl: null, fetchExpires: null } }],
      workInputs: [{ virtual: '/work/a.mp4', name: 'work/a.mp4', file: `work/${CONVERSATION_ID}/a.mp4` }],
    })
    expect(ffprobeCall({ arguments: '-encoders' }, videoContext(CONVERSATION))).toStrictEqual({ args: ['-hide_banner', '-encoders'], inputs: [], workInputs: [] })
  })

  it.each([
    ['-show_format /etc/passwd', 'an absolute path'],
    ['-f hls @c', 'the hls format or an .m3u8 or .m3u file'],
    ['-f:v hls @c', 'the hls format or an .m3u8 or .m3u file'],
    ['-show_format @z', '@z names no image and no clip'],
    ['-show_format @g', '`arguments` names the font @g of this conversation, and ffprobe reads no font. asset_info gives the facts of a font'],
  ])('tells that ffprobe did not run for %j', (text, cause) => {
    const message = refusal(() => ffprobeCall({ arguments: text }, videoContext(FONT_CONVERSATION)))

    expect(message).toContain(cause)
    expect(message).toContain('Dez did not run ffprobe.')
  })
})

describe('joinClipsCall', () => {
  it('gives the clips in the order of the call, and each one once as a file', () => {
    const { clips, inputs } = joinClipsCall({ clips: '@c @d @c' }, CONVERSATION)

    expect(clips.map(({ name }) => name)).toStrictEqual(['c.webm', 'd.webm', 'c.webm'])
    expect(inputs.map(({ id }) => id)).toStrictEqual(['c', 'd'])
  })

  it('takes ids with no @ and with commas', () => {
    expect(joinClipsCall({ clips: 'd, c' }, CONVERSATION).clips.map(({ id }) => id)).toStrictEqual(['d', 'c'])
  })

  it.each([
    ['@c', 'names one clip, and a join needs two or more video clips'],
    [' ', 'names no clip, and a join needs two or more video clips'],
    ['@c @d.webm', '"@d.webm", which is no id of a clip'],
    ['@c @a', '@a is an image'],
    ['@c @b', '@b is an audio clip'],
    ['@c @z', 'No video clip of this conversation has the id @z. Its video clips are @c, @d'],
  ])('refuses the clips %j', (clips, cause) => {
    const message = refusal(() => joinClipsCall({ clips }, CONVERSATION))

    expect(message).toContain(cause)
    expect(message).toContain('Dez started no job.')
    expect(message).not.toContain('/home')
  })

  it('tells that a conversation has no video clip', () => {
    expect(refusal(() => joinClipsCall({ clips: '@c @d' }, [user('u1', 'Join them.')]))).toContain('This conversation has no video clips')
  })

  it('refuses a bad time limit, and tells its own default', () => {
    const message = refusal(() => joinClipsCall({ clips: '@c @d', timeout_seconds: 4000 }, CONVERSATION))

    expect(message).toContain('10 to 3600')
    expect(message).toContain('10 minutes')
  })
})

function factsOf(streams: object[], format?: object): ClipFacts {
  const facts = clipFacts(probeOutput(streams, format))
  if (!facts) throw new Error('The probe output gave no facts.')
  return facts
}

describe('clipFacts', () => {
  it('reads the size, the frame rate, the sound, and the length of a clip', () => {
    expect(factsOf([VP9, OPUS])).toMatchObject({ width: 48, height: 36, frameRate: '5/1', hasAudio: true, duration: 2 })
    expect(factsOf([VP9], { format_name: 'matroska,webm' })).toMatchObject({ hasAudio: false, duration: null })
  })

  it('gives clips with the same streams one signature, whatever their length', () => {
    expect(factsOf([VP9, OPUS], { ...WEBM, duration: '9.5' }).signature).toBe(factsOf([VP9, OPUS]).signature)
  })

  it.each([
    ['another size', [{ ...VP9, width: 64 }, OPUS], WEBM],
    ['another codec', [{ ...VP9, codec_name: 'vp8' }, OPUS], WEBM],
    ['another frame rate', [{ ...VP9, r_frame_rate: '30/1' }, OPUS], WEBM],
    ['other codec setup data', [VP9, { ...OPUS, extradata_hash: 'MD5:20' }], WEBM],
    ['another sound format', [VP9, { ...OPUS, channels: 2, channel_layout: 'stereo' }], WEBM],
    ['no sound', [VP9], WEBM],
    ['another stream order', [{ ...OPUS, index: 0 }, { ...VP9, index: 1 }], WEBM],
    ['a rotation', [{ ...VP9, side_data_list: [{ side_data_type: 'Display Matrix', rotation: 90 }] }, OPUS], WEBM],
    ['another container', [VP9, OPUS], { ...WEBM, format_name: 'mov,mp4,m4a,3gp,3g2,mj2' }],
  ])('gives a clip with %s another signature', (_, streams, format) => {
    expect(factsOf(streams, format).signature).not.toBe(factsOf([VP9, OPUS]).signature)
  })

  it('gives the size of a turned clip as a player shows it', () => {
    expect(factsOf([{ ...VP9, side_data_list: [{ rotation: -90 }] }])).toMatchObject({ width: 36, height: 48 })
    expect(factsOf([{ ...VP9, side_data_list: [{ rotation: 180 }] }])).toMatchObject({ width: 48, height: 36 })
  })

  it.each([
    [{ avg_frame_rate: '0/0', r_frame_rate: '30000/1001' }, '30000/1001'],
    [{ avg_frame_rate: '0/0', r_frame_rate: '1000/1' }, ''],
    [{ avg_frame_rate: '25/1,movie=x', r_frame_rate: '25' }, ''],
    [{ avg_frame_rate: '5/0', r_frame_rate: undefined }, ''],
  ])('takes only a frame rate that a clip can have: %j', (rates, frameRate) => {
    expect(factsOf([{ ...VP9, ...rates }]).frameRate).toBe(frameRate)
  })

  it.each([
    ['an empty object', '{}'],
    ['no JSON', 'c.mp4: Invalid data found when processing input'],
    ['only sound', probeOutput([OPUS])],
    ['a size that is no number', probeOutput([{ ...VP9, width: '48' }])],
    ['a size of 0', probeOutput([{ ...VP9, height: 0 }])],
    ['streams that are no list', JSON.stringify({ streams: 'none', format: WEBM })],
  ])('gives no facts for %s', (_, output) => {
    expect(clipFacts(output)).toBeNull()
  })

  it('asks ffprobe for the facts as JSON, of the copy of the clip', () => {
    const args = joinProbeArgs('c.mp4')

    expect(args.at(-1)).toBe('c.mp4')
    expect(args).toEqual(expect.arrayContaining(['-of', 'json', '-show_data_hash']))
  })
})

describe('joinPlan', () => {
  const facts = factsOf([VP9])
  const withSound = factsOf([{ ...VP9, width: 64, height: 48 }, OPUS], { ...WEBM, duration: '4.0' })

  it('copies the streams of clips that match, from a list file', () => {
    expect(joinPlan([{ name: 'c.webm', facts }, { name: 'd.webm', facts }, { name: 'c.webm', facts }])).toStrictEqual({
      kind: 'copy',
      list: { name: 'list.txt', text: 'ffconcat version 1.0\nfile \'c.webm\'\nfile \'d.webm\'\nfile \'c.webm\'\n' },
      args: [...FFMPEG_FIXED_ARGS, '-f', 'concat', '-i', 'list.txt', '-c', 'copy', 'joined.webm'],
      output: 'joined.webm',
    })
  })

  it('puts the index of a copied MP4 file at its start', () => {
    const plan = joinPlan([{ name: 'c.mp4', facts }, { name: 'd.mp4', facts }])

    expect(plan.args.slice(-5)).toStrictEqual(['-c', 'copy', '-movflags', '+faststart', 'joined.mp4'])
  })

  it('encodes clips of a type that takes no copy', () => {
    expect(joinPlan([{ name: 'c.bin', facts }, { name: 'd.bin', facts }]).kind).toBe('encode')
  })

  it('encodes clips that differ as WebM when the first clip is one, with silence for a clip with no sound', () => {
    const picture = (index: number) => `[${index}:v:0]scale=48:36:force_original_aspect_ratio=decrease,pad=48:36:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=5/1,format=yuv420p[v${index}]`

    expect(joinPlan([{ name: 'c.webm', facts }, { name: 'd.mp4', facts: withSound }])).toStrictEqual({
      kind: 'encode',
      args: [
        ...FFMPEG_FIXED_ARGS,
        '-i', 'c.webm', '-i', 'd.mp4',
        '-filter_complex', [
          picture(0),
          'anullsrc=r=48000:cl=stereo,atrim=duration=2.000[a0]',
          picture(1),
          '[1:a:0]aformat=sample_rates=48000:channel_layouts=stereo[a1]',
          '[v0][a0][v1][a1]concat=n=2:v=1:a=1[v][a]',
        ].join(';'),
        '-map', '[v]', '-map', '[a]',
        '-c:v', 'libvpx-vp9', '-crf', '30', '-b:v', '0', '-row-mt', '1', '-c:a', 'libopus',
        'joined.webm',
      ],
      output: 'joined.webm',
      format: 'WebM (VP9, Opus)',
      width: 48,
      height: 36,
      hasAudio: true,
    })
  })

  it('encodes clips with no sound as MP4, at an even size and 30 frames a second when the first clip tells no rate', () => {
    const odd = factsOf([{ ...VP9, width: 49, height: 37, avg_frame_rate: '0/0', r_frame_rate: '0/0' }])
    const plan = joinPlan([{ name: 'c.mp4', facts: odd }, { name: 'd.webm', facts }])
    const picture = (index: number) => `[${index}:v:0]scale=48:36:force_original_aspect_ratio=decrease,pad=48:36:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p[v${index}]`

    expect(plan).toMatchObject({ kind: 'encode', output: 'joined.mp4', format: 'MP4 (H.264)', width: 48, height: 36, hasAudio: false })
    expect(plan.args.slice(FFMPEG_FIXED_ARGS.length)).toStrictEqual([
      '-i', 'c.mp4', '-i', 'd.webm',
      '-filter_complex', `${picture(0)};${picture(1)};[v0][v1]concat=n=2:v=1:a=0[v]`,
      '-map', '[v]',
      '-c:v', 'libx264', '-crf', '18', '-preset', 'medium', '-movflags', '+faststart',
      'joined.mp4',
    ])
  })

  it('gives a clip with no sound and no known length a start of silence', () => {
    const noLength = factsOf([VP9], { format_name: 'matroska,webm' })
    const plan = joinPlan([{ name: 'c.mp4', facts: withSound }, { name: 'd.webm', facts: noLength }])

    expect(plan.args.join(' ')).toContain('anullsrc=r=48000:cl=stereo,atrim=duration=0.100[a1]')
  })
})

describe('outputFiles', () => {
  it('keeps the new files of a type that Dez stores, in the order of their names', () => {
    const files = [
      { name: 'c.mp4', size: 900 },
      { name: 'out.mp4', size: 500 },
      { name: 'frame_10.jpg', size: 30 },
      { name: 'frame_2.jpg', size: 30 },
      { name: 'clip.MOV', size: 70 },
      { name: 'pic.jpeg', size: 20 },
      { name: 'tone.opus', size: 20 },
    ]

    expect(outputFiles(files, new Set(['c.mp4']))).toStrictEqual({
      kept: [
        { name: 'clip.MOV', kind: 'video', type: 'video/quicktime', extension: 'mov' },
        { name: 'frame_2.jpg', kind: 'image', type: 'image/jpeg', extension: 'jpg' },
        { name: 'frame_10.jpg', kind: 'image', type: 'image/jpeg', extension: 'jpg' },
        { name: 'out.mp4', kind: 'video', type: 'video/mp4', extension: 'mp4' },
        { name: 'pic.jpeg', kind: 'image', type: 'image/jpeg', extension: 'jpg' },
        { name: 'tone.opus', kind: 'audio', type: 'audio/opus', extension: 'opus' },
      ],
      notKept: [],
    })
  })

  it('does not keep a file of another type, an empty file, and a file that is too large, and tells why', () => {
    const files = [
      { name: 'notes.txt', size: 4 },
      { name: 'graph.svg', size: 4 },
      { name: 'ffmpeg2pass-0', size: 4 },
      { name: 'empty.wav', size: 0 },
      { name: 'big.webm', size: MAX_SAVED_CLIP_BYTES + 1 },
      { name: 'most.webm', size: MAX_SAVED_CLIP_BYTES },
    ]
    const { kept, notKept } = outputFiles(files, new Set())

    expect(kept.map(({ name }) => name)).toStrictEqual(['most.webm'])
    expect(notKept).toHaveLength(5)
    expect(notKept).toEqual(expect.arrayContaining([
      'notes.txt (Dez stores no file of its type)',
      'graph.svg (Dez stores no file of its type)',
      'ffmpeg2pass-0 (Dez stores no file of its type)',
      'empty.wav (it is empty)',
    ]))
    expect(notKept.find((text) => text.startsWith('big.webm'))).toContain('it is larger than')
  })
})

describe('savedOutputFiles', () => {
  const workFolder = (virtual: string) => appsPath(virtual, 'save_to', CONVERSATION_ID)

  it('saves every new file of any type in the order of its name, but an empty file and a name that a result could not show', () => {
    const files = [
      { name: 'c.webm', size: 900 },
      { name: 'f10.png', size: 30 },
      { name: 'f2.png', size: 30 },
      { name: 'notes.txt', size: 4 },
      { name: 'graph.svg', size: 4 },
      { name: 'big.webm', size: MAX_SAVED_CLIP_BYTES + 1 },
      { name: 'empty.wav', size: 0 },
      { name: 'home', size: 4 },
    ]
    const { names, notKept } = savedOutputFiles(files, new Set(['c.webm']), workFolder('/work'))

    expect(names).toStrictEqual(['big.webm', 'f2.png', 'f10.png', 'graph.svg', 'notes.txt'])
    expect(notKept).toHaveLength(2)
    expect(notKept[0]).toBe('empty.wav (it is empty)')
    expect(notKept[1]).toMatch(/^home \(/)
  })

  // A file named like the history, moved into /work, would take the path
  // of the folder: every later compaction would then fail to make it.
  it('does not save a file into /work with the name of the compaction history, in any case, and saves one with that name in another folder', () => {
    const files = [
      { name: 'compaction-history', size: 900 },
      { name: 'Compaction-History', size: 900 },
      { name: 'compaction-history.mp4', size: 900 },
    ]
    const { names, notKept } = savedOutputFiles(files, new Set(), workFolder('/work'))

    expect(names).toStrictEqual(['compaction-history.mp4'])
    expect(notKept).toStrictEqual([
      'compaction-history (/work/compaction-history/ holds the text of this conversation before each of its compactions)',
      'Compaction-History (/work/compaction-history/ holds the text of this conversation before each of its compactions)',
    ])
    expect(savedOutputFiles(files, new Set(), workFolder('/work/frames')).names).toStrictEqual(['compaction-history', 'Compaction-History', 'compaction-history.mp4'])
  })
})

const PROGRESS_START = 'frame=    5 fps=0.0 q=0.0 size=       0KiB time=00:00:01.00 bitrate=   0.4kbits/s speed=1.9x    '
const PROGRESS_END = 'frame=   10 fps=9.8 q=-0.0 Lsize=      12KiB time=00:00:02.00 bitrate=  49.1kbits/s speed=1.96x    '

function logOf(...pieces: string[]): ProgramLog {
  const log = new ProgramLog()
  for (const piece of pieces) log.add(piece)
  return log
}

describe('ProgramLog', () => {
  it('joins the pieces of a line, and keeps only the last progress line', () => {
    const log = logOf('[vp9 @ 0x1] a warn', `ing\n${PROGRESS_START}\r`, `${PROGRESS_END}\n[out#0] done\n`)

    expect(log.progress).toBe('frame=10 fps=9.8 q=-0.0 Lsize=12KiB time=00:00:02.00 bitrate=49.1kbits/s speed=1.96x')
    expect(log.end(4000)).toBe(`[vp9 @ 0x1] a warning\n[out#0] done\n${log.progress}`)
  })

  it('gives the progress of a run that is not done', () => {
    const log = logOf(`${PROGRESS_START}\r${PROGRESS_END}`)

    expect(log.progress).toBe('frame=5 fps=0.0 q=0.0 size=0KiB time=00:00:01.00 bitrate=0.4kbits/s speed=1.9x')
    expect(ffmpegStateText(log.progress)).toContain('frame=5 ')
    expect(ffmpegStateText('')).toBe('ffmpeg runs.')
  })

  it('takes the progress of a run with no picture', () => {
    expect(logOf('size=     256KiB time=00:00:10.00 bitrate= 209.7kbits/s speed= 512x    \r').progress).toBe('size=256KiB time=00:00:10.00 bitrate=209.7kbits/s speed=512x')
  })

  it('counts a last line with no line end, and gives the same end twice', () => {
    const log = logOf('one\ntwo')

    expect(log.end(4000)).toBe('one\ntwo')
    expect(log.end(4000)).toBe('one\ntwo')
  })

  it('cuts a long log at the start of a line', () => {
    const log = logOf(Array.from({ length: 100 }, (_, index) => `line ${index}\n`).join(''))

    expect(log.end(30)).toBe('…\nline 97\nline 98\nline 99')
  })

  it('keeps only the end of a log of any size', () => {
    const log = new ProgramLog()
    for (let index = 0; index < 5000; index++) log.add(`a line of the log with the number ${index}\n`)
    log.add('x'.repeat(1_000_000))

    expect(log.end(4000).length).toBeLessThanOrEqual(4001)
    expect(log.end(1_000_000).length).toBeLessThan(20_000)
    expect(log.end(1_000_000)).toContain('the number 4999')
  })

  it('is blank for a run that wrote nothing', () => {
    expect(logOf('', '\n\r\n').end(4000)).toBe('')
  })
})

function outputOf(...pieces: string[]): OutputStart {
  const output = new OutputStart()
  for (const piece of pieces) output.add(piece)
  return output
}

describe('OutputStart', () => {
  it('keeps the first characters of an output, and tells of a cut', () => {
    const whole = outputOf('abc', 'def')
    const cut = outputOf('a'.repeat(PROGRAM_OUTPUT_CAP - 1), 'bc', 'd')

    expect([whole.text, whole.cut]).toStrictEqual(['abcdef', false])
    expect([cut.text, cut.cut]).toStrictEqual([`${'a'.repeat(PROGRAM_OUTPUT_CAP - 1)}b`, true])
  })
})

const NO_FILES: OutputFiles = { kept: [], notKept: [] }
const ENDED = { kind: 'exited', code: 0 } as const

describe('ffmpegRunResult', () => {
  const log = () => logOf('[warn] one\n', `${PROGRESS_END}\n`)

  it('names the kept files in the order of their ids, and the files that Dez did not keep', () => {
    const files: OutputFiles = {
      kept: [
        { name: 'frame.jpg', kind: 'image', type: 'image/jpeg', extension: 'jpg' },
        { name: 'out.mp4', kind: 'video', type: 'video/mp4', extension: 'mp4' },
      ],
      notKept: ['notes.txt (Dez stores no file of its type)'],
    }
    const { text, isError } = ffmpegRunResult({ nullOutput: false }, ENDED, files, log(), outputOf())

    expect(isError).toBe(false)
    expect(text).toContain('made 2 files that Dez keeps: frame.jpg (image), out.mp4 (video clip). The lines at the end give their ids in this order. '
      + 'Dez did not keep notes.txt (Dez stores no file of its type).')
    expect(text).toContain('The end of the log of ffmpeg:\n[warn] one\nframe=10 ')
  })

  it('tells of one kept file', () => {
    const files: OutputFiles = { kept: [{ name: 'out.wav', kind: 'audio', type: 'audio/wav', extension: 'wav' }], notKept: [] }
    const { text } = ffmpegRunResult({ nullOutput: false }, ENDED, files, logOf(), outputOf())

    expect(text).toBe('ffmpeg ended with no error and made 1 file that Dez keeps: out.wav (audio clip). The line at the end gives its id.\nffmpeg wrote no log.')
  })

  it('gives the log of a run that failed, as an error', () => {
    const { text, isError } = ffmpegRunResult({ nullOutput: false }, { kind: 'exited', code: 254 }, NO_FILES, logOf('c.mp4.mp4: No such file or directory\n'), outputOf())

    expect(isError).toBe(true)
    expect(text).toContain('ffmpeg ended with the error code 254, and Dez kept no file.')
    expect(text).toContain('holds only the inputs that the call names as @id')
    expect(text).toContain('c.mp4.mp4: No such file or directory')
  })

  it('tells that a run that the system ended is not a fault of the call', () => {
    const { text, isError } = ffmpegRunResult({ nullOutput: false }, { kind: 'exited', code: null }, NO_FILES, log(), outputOf())

    expect(isError).toBe(true)
    expect(text).toContain('The system ended ffmpeg')
    expect(text).toContain('This is not a fault of the call.')
  })

  it('tells how to get less output after a run that wrote too much', () => {
    const { text, isError } = ffmpegRunResult({ nullOutput: false }, { kind: 'outputTooLarge' }, NO_FILES, log(), outputOf())

    expect(isError).toBe(true)
    expect(text).toContain('-v error')
  })

  it('keeps no file of a run that made more files than one call can have', () => {
    const kept = Array.from({ length: MAX_VIDEO_OUTPUT_FILES + 1 }, (_, index) => ({ name: `f${index}.jpg`, kind: 'image' as const, type: 'image/jpeg', extension: 'jpg' }))
    const { text, isError } = ffmpegRunResult({ nullOutput: false }, ENDED, { kept, notKept: [] }, log(), outputOf())

    expect(isError).toBe(true)
    expect(text).toContain(`made ${MAX_VIDEO_OUTPUT_FILES + 1} files that Dez stores, and Dez keeps at most ${MAX_VIDEO_OUTPUT_FILES}`)
  })

  it('gives what a run with no file printed, with a note for a cut', () => {
    const list = ffmpegRunResult({ nullOutput: false }, ENDED, NO_FILES, logOf(), outputOf(' V..... libx264\n'))
    const long = ffmpegRunResult({ nullOutput: false }, ENDED, NO_FILES, logOf(), outputOf('x'.repeat(PROGRAM_OUTPUT_CAP + 1)))

    expect(list).toStrictEqual({ text: 'ffmpeg ended with no error and made no file. Its output:\nV..... libx264', isError: false })
    expect(long.text).toContain(`These are its first ${PROGRAM_OUTPUT_CAP} characters.`)
  })

  it('takes a run with the null format and no file as done', () => {
    const { text, isError } = ffmpegRunResult({ nullOutput: true }, ENDED, NO_FILES, logOf('[Parsed_volumedetect_0 @ 0x1] mean_volume: -9.0 dB\n'), outputOf())

    expect(isError).toBe(false)
    expect(text).toContain('It made no file, as the call asked for with -f null.')
    expect(text).toContain('mean_volume: -9.0 dB')
  })

  it('tells how to name an output after a run that made no file that Dez keeps', () => {
    const { text, isError } = ffmpegRunResult({ nullOutput: false }, ENDED, { kept: [], notKept: ['out.mkv (Dez stores no file of its type)'] }, log(), outputOf())

    expect(isError).toBe(true)
    expect(text).toContain('it made no new file that Dez keeps. Dez did not keep out.mkv (Dez stores no file of its type).')
    expect(text).toContain('.mp4, .webm, .mov')
    expect(text).toContain('.jpg, .png, .gif')
  })
})

describe('ffmpegSaveResult', () => {
  const log = () => logOf('[warn] one\n', `${PROGRESS_END}\n`)
  const saveTo = ffmpegCall({ arguments: '-i @c -vf fps=1 f%04d.png', save_to: '/work/frames' }, videoContext(CONVERSATION)).saveTo
  if (saveTo === null) throw new Error('The call has no save_to.')
  const saved = (count: number): SavedFiles => ({ names: Array.from({ length: count }, (_, index) => `f${index + 1}.png`), notKept: [] })

  it('names the path of each saved file, and tells that the files are not in the reply', () => {
    const { text, isError } = ffmpegSaveResult(saveTo, { nullOutput: false }, ENDED, { names: ['a.png', 'b.txt'], notKept: ['empty.wav (it is empty)'] }, log(), outputOf())

    expect(isError).toBe(false)
    expect(text).toContain('/work/frames/a.png, /work/frames/b.txt.')
    expect(text).toContain('Dez did not keep empty.wav (it is empty).')
    expect(text).toContain('They are not in your reply.')
    expect(text).toContain('The end of the log of ffmpeg:\n[warn] one\nframe=10 ')
  })

  it('names at most 20 paths, and counts the rest', () => {
    const { text } = ffmpegSaveResult(saveTo, { nullOutput: false }, ENDED, saved(25), log(), outputOf())

    expect(text).toContain('/work/frames/f20.png, and 5 more.')
    expect(text).not.toContain('/work/frames/f21.png')
  })

  it('saves no file of a run that made more files than one call can save', () => {
    const { text, isError } = ffmpegSaveResult(saveTo, { nullOutput: false }, ENDED, saved(MAX_SAVED_WORK_FILES + 1), log(), outputOf())

    expect(isError).toBe(true)
    expect(text).toContain('so it saved none')
    expect(ffmpegSaveResult(saveTo, { nullOutput: false }, ENDED, saved(MAX_SAVED_WORK_FILES), log(), outputOf()).isError).toBe(false)
  })

  it('gives the log of a run that failed, as an error', () => {
    const { text, isError } = ffmpegSaveResult(saveTo, { nullOutput: false }, { kind: 'exited', code: 1 }, saved(2), logOf('bad filter\n'), outputOf())

    expect(isError).toBe(true)
    expect(text).toContain('ffmpeg ended with the error code 1, and Dez kept no file.')
    expect(text).toContain('bad filter')
  })

  it('tells how to name an output after a run that made no file, with no list of endings', () => {
    const { text, isError } = ffmpegSaveResult(saveTo, { nullOutput: false }, ENDED, { names: [], notKept: [] }, log(), outputOf())

    expect(isError).toBe(true)
    expect(text).toContain('Give each output a new file name with no folder')
    expect(text).not.toContain('.mp4, .webm')
  })
})

describe('joinRunResult', () => {
  const copy: JoinPlan = { kind: 'copy', list: { name: 'list.txt', text: '' }, args: [], output: 'joined.webm' }
  const encode: JoinPlan = { kind: 'encode', args: [], output: 'joined.mp4', format: 'MP4 (H.264, AAC)', width: 1280, height: 720, hasAudio: true }

  it('tells that a copy made no new encode', () => {
    expect(joinRunResult(copy, 3, ENDED, true, [], logOf())).toStrictEqual({ text: 'Joined the 3 clips into one clip with no new encode: their streams match.', isError: false })
  })

  it('tells the format of a new encode, and why Dez made one', () => {
    const { text, isError } = joinRunResult(encode, 2, ENDED, true, [], logOf())

    expect(isError).toBe(false)
    expect(text).toContain('Joined the 2 clips into one 1280x720 MP4 (H.264, AAC) clip.')
    expect(text).toContain('their streams do not match')
    expect(text).toContain('A clip with no sound has silence in the new clip.')
    expect(joinRunResult({ ...encode, hasAudio: false }, 2, ENDED, true, [], logOf()).text).not.toContain('silence')
  })

  it('gives the log of a join that failed, or that made no clip, as an error', () => {
    const failed = joinRunResult(encode, 2, { kind: 'exited', code: 8 }, false, [], logOf('Error opening output files\n'))
    const empty = joinRunResult(copy, 2, ENDED, false, [], logOf('[warn] nothing\n'))

    expect(failed.isError).toBe(true)
    expect(failed.text).toContain('Dez could not join the clips.')
    expect(failed.text).toContain('Error opening output files')
    expect(empty.isError).toBe(true)
    expect(empty.text).toContain('it made no clip that Dez can store')
    expect(empty.text).toContain('[warn] nothing')
  })

  it('tells why Dez did not keep the clip that a join made', () => {
    const { text, isError } = joinRunResult(copy, 2, ENDED, false, ['joined.webm (it is empty)'], logOf())

    expect(isError).toBe(true)
    expect(text).toContain('it made no clip that Dez can store. Dez did not keep joined.webm (it is empty). This is not a fault of the call.')
  })

  // A join call has only its clips: Dez builds the ffmpeg arguments.
  it.each([
    [{ kind: 'exited', code: 8 }, 'call again without that clip. Else this is not a fault of the call: tell the user.'],
    [{ kind: 'outputTooLarge' }, 'This is not a fault of the call. Tell the user.'],
  ] as const)('tells a fix that a join call can make after a failed run: %j', (end, advice) => {
    const { text } = joinRunResult(copy, 2, end, false, [], logOf('[warn] one\n'))

    expect(text).toContain(advice)
    expect(text).not.toMatch(/argument|log level|-v /)
  })
})

describe('joinProbeFailedText', () => {
  it.each([
    [{ kind: 'exited', code: 1 }, 'error code 1'],
    [{ kind: 'exited', code: null }, 'the system ended it'],
    [{ kind: 'timedOut' }, 'it did not end within 60 seconds'],
    [{ kind: 'outputTooLarge' }, 'it wrote more than 1.0 MB of output'],
  ] as const)('tells how the ffprobe run of a clip that it could not read ended: %j', (end, text) => {
    const failed = joinProbeFailedText('c', end, ' c.mp4: Invalid data found when processing input\n')

    expect(failed).toContain(`ffprobe could not read the video clip @c (${text}), so Dez joined nothing`)
    expect(failed).toContain('This is not a fault of the call.')
    expect(failed.endsWith('\nThe output of ffprobe:\nc.mp4: Invalid data found when processing input')).toBe(true)
    expect(joinProbeFailedText('c', end, ' \n')).not.toContain('The output of ffprobe')
  })
})

describe('the ffprobe results', () => {
  it('gives the standard output, then the error output', () => {
    expect(ffprobeResultText([], outputOf('{ "format": {} }\n'), outputOf('Input #0, mov\n'))).toBe('{ "format": {} }\n\nInput #0, mov')
    expect(ffprobeResultText([], outputOf(), outputOf(' \n'))).toBe('ffprobe ended with no error and wrote nothing.')
  })

  it('tells of a cut and of a JPEG copy in the first lines', () => {
    const { inputs } = ffprobeCall({ arguments: '-show_frames @e @f @a' }, videoContext(CONVERSATION))
    const text = ffprobeResultText(inputs, outputOf('x'.repeat(PROGRAM_OUTPUT_CAP)), outputOf('warn'))
    const lines = text.split('\n')

    expect(lines[0]).toContain(`these are the first ${PROGRAM_OUTPUT_CAP} characters`)
    expect(lines[0]).toContain('-show_entries')
    expect(lines[1]).toBe('The image @f went to ffprobe as a JPEG copy, with white in place of transparent pixels: the facts are those of the copy.')
    expect(lines[2]).toBe('x'.repeat(PROGRAM_OUTPUT_CAP))
    expect(lines).toHaveLength(3)
  })

  it('tells why a run failed, with what ffprobe wrote', () => {
    expect(ffprobeFailedText({ kind: 'exited', code: 1 }, outputOf('{}\n'), outputOf('c.mp4: Invalid data found when processing input\n')))
      .toContain('ffprobe ended with the error code 1.')
    expect(ffprobeFailedText({ kind: 'exited', code: 1 }, outputOf('{}\n'), outputOf('c.mp4: Invalid data\n'))).toContain('{}\n\nc.mp4: Invalid data')
    expect(ffprobeFailedText({ kind: 'exited', code: null }, outputOf(), outputOf())).toContain('This is not a fault of the call.')
    expect(ffprobeFailedText({ kind: 'timedOut' }, outputOf(), outputOf())).toContain('did not end within 60 seconds')
    expect(ffprobeFailedText({ kind: 'outputTooLarge' }, outputOf(), outputOf())).toContain('-show_entries')
  })
})
