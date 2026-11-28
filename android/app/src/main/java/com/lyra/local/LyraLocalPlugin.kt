package com.lyra.local

import android.content.ContentValues
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.StatFs
import android.provider.MediaStore
import android.util.Base64
import android.view.WindowManager
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.google.ai.edge.litertlm.Backend
import com.google.ai.edge.litertlm.Content
import com.google.ai.edge.litertlm.Contents
import com.google.ai.edge.litertlm.Conversation
import com.google.ai.edge.litertlm.ConversationConfig
import com.google.ai.edge.litertlm.Engine
import com.google.ai.edge.litertlm.EngineConfig
import com.google.ai.edge.litertlm.Message
import com.google.ai.edge.litertlm.MessageCallback
import com.google.ai.edge.litertlm.SamplerConfig
import com.k2fsa.sherpa.onnx.OfflineTts
import com.k2fsa.sherpa.onnx.OfflineTtsConfig
import com.k2fsa.sherpa.onnx.OfflineTtsKokoroModelConfig
import com.k2fsa.sherpa.onnx.OfflineTtsModelConfig
import org.apache.commons.compress.archivers.tar.TarArchiveInputStream
import org.apache.commons.compress.compressors.bzip2.BZip2CompressorInputStream
import java.io.BufferedInputStream
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.abs
import kotlin.math.min

/**
 * Lyra on the phone, with nothing in the cloud (Lyra-app-local, 2026-11-27).
 *  - brain: Gemma 4 E2B through Google's LiteRT-LM, downloaded once on first open
 *  - voice: Kokoro through sherpa-onnx, downloaded once on first open
 *  - phone things: the dialler, YouTube, saving photos, keeping the screen on
 * No accounts, no keys. After the first download she works offline (weather, radio and YouTube need the internet).
 */
@CapacitorPlugin(name = "LyraLocal")
class LyraLocalPlugin : Plugin() {

    companion object {
        // Two sizes of mind; she picks by the phone's memory (0.1.3: Gemma ran out of memory on a 4-6 GB Galaxy A15).
        //  big:   Gemma 4 E2B (Apache-2.0, 2.6 GB) for phones with 8 GB of RAM or more
        //  small: LFM2.5-VL-1.6B (LFM Open License, 1.3 GB) for everything else. Still sees pictures. The "fixB"
        //         build lets the runtime see the whole picture (the stock file only shows it the top quarter).
        val BRAINS = mapOf(
            "big" to Pair("https://huggingface.co/litert-community/gemma-4-E2B-it-litert-lm/resolve/main/gemma-4-E2B-it.litertlm", "gemma-4-E2B-it.litertlm"),
            "small" to Pair("https://huggingface.co/litert-community/LFM2.5-VL-1.6B/resolve/main/LFM2.5-VL-1.6B_int4_fixB.litertlm", "LFM2.5-VL-1.6B_int4_fixB.litertlm"),
            //  tiny:  LFM2.5-VL-450M (0.4 GB), for when the small one won't fit (0.1.5: a 3.8 GB Galaxy A15). Still sees.
            "tiny" to Pair("https://huggingface.co/litert-community/LFM2.5-VL-450M/resolve/main/LFM2.5-VL-450M_int4_fixB.litertlm", "LFM2.5-VL-450M_int4_fixB.litertlm"),
            //  pages: pages-lyra (0.3 GB), a friend's Pythia 410M trained to talk like Lyra (0.3.0). Quick on a 4 GB
            //         phone, but no eyes. It comes inside the app, so nothing to download.
            "pages" to Pair("asset:brain/pages-lyra.gguf", "pages-lyra.gguf"),
        )
        // 0.1.5: an 8 GB phone (Galaxy A15) couldn't hold Gemma beside Android itself, so big needs a 12 GB phone
        const val BIG_RAM = 11_000_000_000L
        // 0.2.2: a 3.8 GB Galaxy A15 ran out of memory with the small mind and took a minute a reply with the tiny one
        const val SMALL_RAM = 6_000_000_000L
        // (the tiny 450M loops, so it's no longer a step: pages-lyra replaces it)
        val SMALLER = mapOf("big" to "small", "small" to "pages")
        fun sizeFor(ram: Long) = if (ram >= BIG_RAM) "big" else if (ram >= SMALL_RAM) "small" else "pages"
        // Kokoro v1.0: sherpa-onnx 2.x reads words through a lexicon, which the older en-v0_19 package doesn't have
        const val VOICE_URL = "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-int8-multi-lang-v1_0.tar.bz2"
        const val VOICE_DIR = "kokoro-int8-multi-lang-v1_0"
        val OLD_VOICE_DIRS = listOf("kokoro-int8-en-v0_19")
    }

    private val brainPool = Executors.newSingleThreadExecutor()
    private val voicePool = Executors.newSingleThreadExecutor()
    private val netPool = Executors.newCachedThreadPool()

    private var engine: Engine? = null
    private var conversation: Conversation? = null
    private var pages: LlamaBrain? = null
    private var backendName = ""
    private var tts: OfflineTts? = null

    private fun dir(): File = context.getExternalFilesDir(null) ?: context.filesDir

    // ---------------- staying safe after a crash ----------------
    // A crash inside the GPU code takes the whole app down, and nothing can catch it. So: write down "using the
    // GPU now" before each GPU step and clear it after. If she opens and finds it still written, the GPU crashed
    // last time, and from then on she thinks on the CPU (slower, but she works).
    private val flags by lazy { context.getSharedPreferences("lyra_native", android.content.Context.MODE_PRIVATE) }
    private fun mark(key: String, on: Boolean) { flags.edit().putBoolean(key, on).commit() }
    private fun crashFile() = File(context.filesDir, "last-problem.txt")

    override fun load() {
        super.load()
        if (flags.getBoolean("gpuStarting", false) || flags.getBoolean("gpuThinking", false)) {
            flags.edit().putBoolean("gpuBad", true).putBoolean("gpuStarting", false).putBoolean("gpuThinking", false).commit()
            note("Her mind crashed on this phone's GPU, so she now uses the CPU.")
        }
        if (Build.VERSION.SDK_INT >= 30) try {
            val am = context.getSystemService(android.content.Context.ACTIVITY_SERVICE) as android.app.ActivityManager
            val last = am.getHistoricalProcessExitReasons(context.packageName, 0, 1).firstOrNull()
            if (last != null && last.reason == android.app.ApplicationExitInfo.REASON_LOW_MEMORY && last.timestamp > flags.getLong("oomSeen", 0)) {
                flags.edit().putLong("oomSeen", last.timestamp).commit()
                val now = flags.getString("brainSize", null) ?: sizeFor(ramBytes())
                val down = SMALLER[now]
                if (down != null) {
                    flags.edit().putString("brainSize", down).commit()
                    note("The phone ran out of memory with her $now mind, so she switches to the $down one.")
                }
            }
        } catch (_: Throwable) {}
        if (flags.getString("brainSize", "") == "big" && ramBytes() < BIG_RAM) {
            flags.edit().putString("brainSize", "small").commit()
            note("This phone has ${"%.1f".format(ramBytes() / 1e9)} GB of memory, so she uses the smaller mind.")
        }
        // 0.3.0: the tiny mind is retired; pages-lyra takes its place (and a 4 GB phone on the small one moves too)
        val was = flags.getString("brainSize", "")
        if (was == "tiny" || (was == "small" && ramBytes() < SMALL_RAM)) {
            flags.edit().putString("brainSize", "pages").commit()
            File(dir(), BRAINS[was]!!.second).delete()
            note("She now uses pages-lyra, her quick small mind, on this ${"%.1f".format(ramBytes() / 1e9)} GB phone.")
        }
        if (flags.getBoolean("voiceMaking", false)) { mark("voiceMaking", false); note("The app closed while her voice was speaking (the crash was in the voice).") }
        val before = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { t, e ->
            try { note("Crash in ${t.name}:\n" + android.util.Log.getStackTraceString(e).take(6000)) } catch (_: Throwable) {}
            before?.uncaughtException(t, e)
        }
    }
    private fun note(text: String) {
        try {
            val f = crashFile()
            val old = if (f.exists()) f.readText().takeLast(12000) else ""
            f.writeText(old + "${java.util.Date()} · ${Build.MANUFACTURER} ${Build.MODEL} · Android ${Build.VERSION.RELEASE}\n$text\n\n")
        } catch (_: Throwable) {}
    }
    @PluginMethod
    fun clearProblems(call: PluginCall) { crashFile().delete(); call.resolve() }

    // What went wrong last time, for a family member to copy and send (Settings → About).
    @PluginMethod
    fun lastProblem(call: PluginCall) {
        val parts = ArrayList<String>()
        if (crashFile().exists()) parts.add(crashFile().readText())
        if (Build.VERSION.SDK_INT >= 30) try {
            val am = context.getSystemService(android.content.Context.ACTIVITY_SERVICE) as android.app.ActivityManager
            for (x in am.getHistoricalProcessExitReasons(context.packageName, 0, 5)) {
                if (x.reason == android.app.ApplicationExitInfo.REASON_CRASH || x.reason == android.app.ApplicationExitInfo.REASON_CRASH_NATIVE ||
                    x.reason == android.app.ApplicationExitInfo.REASON_LOW_MEMORY || x.reason == android.app.ApplicationExitInfo.REASON_ANR) {
                    val kind = mapOf(4 to "crash", 5 to "native crash", 3 to "out of memory", 6 to "froze").getOrDefault(x.reason, "reason ${x.reason}")
                    parts.add("${java.util.Date(x.timestamp)}: $kind. ${x.description ?: ""} (memory in use ${x.pss / 1024} MB)")
                }
            }
        } catch (_: Throwable) {}
        val r = JSObject()
        r.put("text", parts.joinToString("\n"))
        r.put("gpuBad", flags.getBoolean("gpuBad", false))
        r.put("startMs", flags.getLong("brainStartMs", 0))
        r.put("model", "${Build.MANUFACTURER} ${Build.MODEL}, Android ${Build.VERSION.RELEASE}, ${"%.1f".format(ramBytes() / 1e9)} GB RAM, ${brainSize()} mind")
        call.resolve(r)
    }
    private fun ramBytes(): Long {
        val am = context.getSystemService(android.content.Context.ACTIVITY_SERVICE) as android.app.ActivityManager
        val mi = android.app.ActivityManager.MemoryInfo(); am.getMemoryInfo(mi); return mi.totalMem
    }
    // big or small: set once from the phone's memory, and stepped down for good after an out-of-memory close
    // The tiny 450M mind is only a last resort (0.2.0 test: it loops and loses track of who's who in a conversation),
    // so a 4 GB phone starts on the small one, which ran fine on a 4 GB emulator (1.3 GB in use)
    private fun brainSize(): String = flags.getString("brainSize", null) ?: sizeFor(ramBytes()).also {
        flags.edit().putString("brainSize", it).commit()
    }
    private fun brainFile() = File(dir(), BRAINS[brainSize()]!!.second)
    private fun voiceDir() = File(dir(), VOICE_DIR)
    private fun voiceReady() = File(voiceDir(), "model.int8.onnx").exists() && File(voiceDir(), "voices.bin").exists() && File(voiceDir(), "lexicon-gb-en.txt").exists()
    private fun brainReady() = brainFile().exists() && brainFile().length() > 200_000_000L

    // ---------------- what's on the phone ----------------
    @PluginMethod
    fun status(call: PluginCall) {
        val am = context.getSystemService(android.content.Context.ACTIVITY_SERVICE) as android.app.ActivityManager
        val mi = android.app.ActivityManager.MemoryInfo(); am.getMemoryInfo(mi)
        val res = JSObject()
        res.put("brainDownloaded", brainReady())
        res.put("voiceDownloaded", voiceReady())
        res.put("brainLoaded", conversation != null || pages != null)
        res.put("voiceLoaded", tts != null)
        res.put("backend", backendName)
        res.put("brainSize", brainSize())
        res.put("otherBrain", BRAINS.any { it.key != brainSize() && File(dir(), it.value.second).exists() })
        res.put("freeBytes", StatFs(dir().path).availableBytes)
        res.put("ramBytes", mi.totalMem)
        call.resolve(res)
    }

    // ---------------- first-open download (resumes if the phone drops the connection) ----------------
    @PluginMethod
    fun download(call: PluginCall) {
        val what = call.getString("what", "brain")!!
        netPool.execute {
            try {
                if (what == "brain") {
                    if (!brainReady()) {
                        for ((size, b) in BRAINS) if (size != brainSize()) { File(dir(), b.second).delete(); File(dir(), b.second + ".part").delete() }
                        val from = BRAINS[brainSize()]!!.first
                        if (from.startsWith("asset:")) unpackAsset(from.removePrefix("asset:"), brainFile(), what)
                        else fetch(from, brainFile(), what)
                    }
                } else {
                    if (!voiceReady()) {
                        for (old in OLD_VOICE_DIRS) File(dir(), old).deleteRecursively() // an older voice package: room for the new one
                        val tar = File(dir(), "voice.tar.bz2")
                        fetch(VOICE_URL, tar, what)
                        progress(what, "unpacking", 1, 1)
                        untar(tar, dir())
                        tar.delete()
                    }
                }
                call.resolve()
            } catch (e: Exception) {
                call.reject(e.message ?: "download failed")
            }
        }
    }

    private fun progress(what: String, stage: String, done: Long, total: Long) {
        val o = JSObject()
        o.put("what", what); o.put("stage", stage); o.put("done", done); o.put("total", total)
        notifyListeners("progress", o)
    }

    private fun fetch(url: String, out: File, what: String) {
        val part = File(out.path + ".part")
        var tries = 0
        while (true) {
            try {
                var have = if (part.exists()) part.length() else 0L
                var u = URL(url)
                var c: HttpURLConnection
                var hops = 0
                while (true) { // follow redirects ourselves (Hugging Face and GitHub send people to a CDN)
                    c = u.openConnection() as HttpURLConnection
                    c.instanceFollowRedirects = false
                    c.connectTimeout = 20000; c.readTimeout = 30000
                    c.setRequestProperty("User-Agent", "LyraLocal/0.1")
                    if (have > 0) c.setRequestProperty("Range", "bytes=$have-")
                    val code = c.responseCode
                    if (code in 300..399 && hops++ < 8) { u = URL(u, c.getHeaderField("Location")); c.disconnect(); continue }
                    break
                }
                val code = c.responseCode
                if (code == 416) { part.renameTo(out); return } // already complete
                if (code !in 200..299) throw Exception("The download server said $code")
                if (code == 200) have = 0 // the server ignored our resume: start again
                val total = have + c.contentLengthLong.coerceAtLeast(0)
                val need = (total - have) + 200_000_000L
                if (StatFs(dir().path).availableBytes < need) throw Exception("NOSPACE:" + need)
                c.inputStream.use { inp ->
                    FileOutputStream(part, have > 0).use { o ->
                        val buf = ByteArray(1 shl 16)
                        var n: Int; var last = 0L; var done = have
                        while (inp.read(buf).also { n = it } > 0) {
                            o.write(buf, 0, n); done += n
                            val now = System.currentTimeMillis()
                            if (now - last > 400) { progress(what, "downloading", done, total); last = now }
                        }
                        progress(what, "downloading", done, total)
                    }
                }
                if (out.exists()) out.delete()
                if (!part.renameTo(out)) throw Exception("Couldn't save the download")
                return
            } catch (e: Exception) {
                if ((e.message ?: "").startsWith("NOSPACE") || ++tries > 30) throw e
                progress(what, "waiting", if (part.exists()) part.length() else 0, 0)
                Thread.sleep(min(30_000L, 2_000L * tries)) // the signal dropped: wait, then carry on where it stopped
            }
        }
    }

    // a mind that comes inside the app: copied out once, so it can be read straight from a file
    private fun unpackAsset(name: String, out: File, what: String) {
        val part = File(out.path + ".part")
        val total = try { context.assets.openFd(name).use { it.length } } catch (_: Exception) { 0L }
        if (total > 0 && StatFs(dir().path).availableBytes < total + 100_000_000L) throw Exception("NOSPACE:" + (total + 100_000_000L))
        context.assets.open(name).use { inp ->
            FileOutputStream(part).use { o ->
                val buf = ByteArray(1 shl 16); var n: Int; var done = 0L; var last = 0L
                while (inp.read(buf).also { n = it } > 0) {
                    o.write(buf, 0, n); done += n
                    val now = System.currentTimeMillis()
                    if (now - last > 300) { progress(what, "downloading", done, total); last = now }
                }
            }
        }
        if (out.exists()) out.delete()
        if (!part.renameTo(out)) throw Exception("Couldn't save her mind")
    }

    private fun untar(tar: File, into: File) {
        TarArchiveInputStream(BZip2CompressorInputStream(BufferedInputStream(tar.inputStream(), 1 shl 16))).use { t ->
            val root = into.canonicalPath
            while (true) {
                val e = t.nextEntry ?: break
                val f = File(into, e.name)
                if (!f.canonicalPath.startsWith(root)) continue // never write outside her folder
                if (e.isDirectory) { f.mkdirs(); continue }
                f.parentFile?.mkdirs()
                FileOutputStream(f).use { t.copyTo(it) }
            }
        }
    }

    // ---------------- her brain ----------------
    @PluginMethod
    fun loadBrain(call: PluginCall) {
        brainPool.execute {
            try {
                val started = System.currentTimeMillis()
                if (brainSize() == "pages") {
                    if (!brainReady()) throw IllegalStateException("Her brain isn't downloaded yet")
                    if (pages == null) pages = LlamaBrain.open(brainFile().path, 4)
                    backendName = "cpu"
                    pagesHistory(call.getArray("history"))
                    pages?.warm()
                } else {
                if (engine == null) startEngine(false)
                newConversation(call.getString("system", "")!!, call.getArray("history"), call.getInt("maxTokens", 220)!!)
                }
                val ms = System.currentTimeMillis() - started
                // her mind works: a bigger one left over from before is only taking up room
                for ((size, b) in BRAINS) if (size != brainSize()) { File(dir(), b.second).delete(); File(dir(), b.second + ".part").delete() }
                File(dir(), "mind-cache").listFiles()?.forEach { if (!it.name.startsWith(brainFile().name)) it.delete() }
                flags.edit().putLong("brainStartMs", ms).commit()
                val r = JSObject(); r.put("backend", backendName); r.put("size", brainSize()); r.put("ms", ms); call.resolve(r)
            } catch (e: Throwable) {
                val size = brainSize()
                note("Her $size mind wouldn't start: ${e.javaClass.simpleName}: ${e.message}")
                val down = SMALLER[size]
                // a smaller mind only helps when this one didn't fit, not when a setting was wrong
                if (down != null && e !is IllegalArgumentException && e !is IllegalStateException) {
                    // too much for this phone: from now on the next size down (the app then downloads it)
                    flags.edit().putString("brainSize", down).commit()
                    call.reject("STEPDOWN:$down")
                } else call.reject(e.message ?: "brain failed")
            }
        }
    }

    // Her eyes (the vision part, 0.4 GB) load only the first time she's asked to look (0.1.5): she starts sooner and
    // a 4 GB phone keeps that memory free for everything else.
    private var engineSees = false
    private fun startEngine(eyes: Boolean) {
        if (!brainReady()) throw Exception("Her brain isn't downloaded yet")
        // her mind's prepared cache: kept with her files, so Android doesn't clear it and she starts faster next time
        val cache = File(dir(), "mind-cache").apply { mkdirs() }.path
        val tries = ArrayList<Pair<String, () -> Backend>>()
        if (!flags.getBoolean("gpuBad", false)) tries.add("gpu" to { Backend.GPU() as Backend })
        tries.add("cpu" to { Backend.CPU() as Backend })
        var last: Exception? = null
        for ((name, make) in tries) {
            try {
                if (name == "gpu") mark("gpuStarting", true)
                val e = Engine(EngineConfig(modelPath = brainFile().path, backend = make(), visionBackend = if (eyes) make() else null,
                    maxNumTokens = 4096, maxNumImages = if (eyes) 1 else null, cacheDir = cache))
                e.initialize()
                engine = e; backendName = name; engineSees = eyes
                mark("gpuStarting", false)
                return
            } catch (ex: Exception) { last = ex; mark("gpuStarting", false) }
        }
        throw last ?: Exception("Her brain wouldn't start")
    }
    private fun restartEngine(eyes: Boolean) {
        conversation?.close(); conversation = null
        engine?.close(); engine = null
        startEngine(eyes)
        newConversation(lastSystem, lastHistory, lastMax)
    }

    // Frees her brain (0.2.3: while NVIDIA answers, a 4 GB phone gets about a gigabyte back). loadBrain starts it again.
    @PluginMethod
    fun unloadBrain(call: PluginCall) {
        brainPool.execute {
            try { conversation?.close() } catch (_: Throwable) { }
            try { engine?.close() } catch (_: Throwable) { }
            try { pages?.close() } catch (_: Throwable) { }
            conversation = null; engine = null; pages = null; backendName = ""; engineSees = false
            System.gc()
            call.resolve()
        }
    }

    // A fresh conversation: her instructions plus the last few turns, so she remembers what was just said.
    @PluginMethod
    fun resetChat(call: PluginCall) {
        brainPool.execute {
            try {
                if (pages != null) { pagesHistory(call.getArray("history")); pages?.warm() }
                else newConversation(call.getString("system", "")!!, call.getArray("history"), call.getInt("maxTokens", 220)!!)
                call.resolve()
            }
            catch (e: Throwable) { call.reject(e.message ?: "reset failed") }
        }
    }

    // maxOut: the most she says in one go (short replies come quicker; the life story asks for more)
    private var lastSystem = ""; private var lastHistory: com.getcapacitor.JSArray? = null; private var lastMax = 220
    private fun newConversation(system: String, history: com.getcapacitor.JSArray?, maxOut: Int) {
        lastSystem = system; lastHistory = history; lastMax = maxOut
        val e = engine ?: throw Exception("Her brain isn't loaded")
        conversation?.close(); conversation = null
        val past = ArrayList<Message>()
        if (history != null) for (i in 0 until history.length()) {
            val h = history.getJSONObject(i)
            val t = h.optString("text")
            if (t.isBlank()) continue
            past.add(if (h.optString("role") == "her") Message.model(t) else Message.user(t))
        }
        conversation = e.createConversation(ConversationConfig(
            systemInstruction = Contents.of(system),
            initialMessages = past,
            samplerConfig = SamplerConfig(40, 0.95, 0.7, 0),
            maxOutputToken = maxOut,
            // read her instructions now, while nobody is waiting, not when they first speak (15 s on a slow phone)
            prefillPrefaceOnInit = true,
        ))
    }

    // pages-lyra has no instructions to read: she only needs the last few lines of the conversation
    private fun pagesHistory(history: com.getcapacitor.JSArray?) {
        val p = pages ?: return
        p.turns.clear()
        if (history != null) for (i in 0 until history.length()) {
            val h = history.getJSONObject(i)
            val t = h.optString("text")
            if (t.isNotBlank()) p.turns.add((h.optString("role") == "her") to t)
        }
    }

    private fun textOf(m: Message): String =
        m.contents.contents.filterIsInstance<Content.Text>().joinToString("") { it.text }

    // One turn. The words stream back as "token" events while she thinks; the call ends with the whole reply.
    @PluginMethod
    fun chat(call: PluginCall) {
        val text = call.getString("text", "")!!
        val image = call.getString("image")
        brainPool.execute {
            val small = pages
            if (small != null) {
                if (!image.isNullOrEmpty()) { call.reject("NOEYES"); return@execute }
                try {
                    val r = small.say(text, 90) { piece -> val o = JSObject(); o.put("text", piece); notifyListeners("token", o) }
                    val o = JSObject(); o.put("text", r); call.resolve(o)
                } catch (e: Throwable) { call.reject(e.message ?: "she lost her train of thought") }
                return@execute
            }
            if (!image.isNullOrEmpty() && !engineSees && engine != null) {
                // the first time she's asked to look: start her again with her eyes
                try { restartEngine(true) }
                catch (e: Throwable) {
                    note("Her eyes wouldn't start: ${e.javaClass.simpleName}: ${e.message}")
                    try { restartEngine(false) } catch (_: Throwable) { }
                    call.reject("NOEYES"); return@execute
                }
            }
            val conv = conversation
            if (conv == null) { call.reject("Her brain isn't loaded"); return@execute }
            val parts = ArrayList<Content>()
            if (!image.isNullOrEmpty()) parts.add(Content.ImageBytes(Base64.decode(image, Base64.DEFAULT)))
            parts.add(Content.Text(text))
            val all = StringBuilder()
            val lock = Object()
            var failed: Throwable? = null
            var finished = false
            val onGpu = backendName == "gpu"
            if (onGpu) mark("gpuThinking", true)
            conv.sendMessageAsync(Contents.of(parts), object : MessageCallback {
                override fun onMessage(message: Message) {
                    val piece = textOf(message)
                    if (piece.isNotEmpty()) {
                        all.append(piece)
                        val o = JSObject(); o.put("text", piece); notifyListeners("token", o)
                    }
                }
                override fun onDone() { synchronized(lock) { finished = true; lock.notifyAll() } }
                override fun onError(throwable: Throwable) { synchronized(lock) { failed = throwable; finished = true; lock.notifyAll() } }
            })
            synchronized(lock) { while (!finished) lock.wait(120_000) }
            if (onGpu) mark("gpuThinking", false)
            if (failed != null) { call.reject(failed?.message ?: "she lost her train of thought"); return@execute }
            val r = JSObject(); r.put("text", all.toString()); call.resolve(r)
        }
    }

    // ---------------- her voice ----------------
    private val speakQueue = LinkedBlockingQueue<Pair<Int, String>>()
    private val speakGen = AtomicInteger(0)
    private var track: AudioTrack? = null
    @Volatile private var voiceId = 21    // bf_emma (a warm British voice)
    @Volatile private var voiceSpeed = 0.9f // a little slower than normal: easier to follow
    private var player: Thread? = null

    // The phone's own voice (Android TextToSpeech): instant, nothing to download. Kokoro sounds more natural,
    // but on many phones it takes seconds per sentence, so it's an option in Settings ("natural voice").
    private var phone: android.speech.tts.TextToSpeech? = null
    private val utterances = java.util.concurrent.ConcurrentHashMap<String, String>()
    @Volatile private var useKokoro = false
    @Volatile private var phoneVoiceName = ""

    private fun phoneVoice(onReady: (Boolean) -> Unit) {
        if (phone != null) { onReady(true); return }
        var t: android.speech.tts.TextToSpeech? = null
        t = android.speech.tts.TextToSpeech(context) { status ->
            if (status != android.speech.tts.TextToSpeech.SUCCESS) { onReady(false); return@TextToSpeech }
            val tt = t!!
            val want = java.util.Locale.getDefault()
            tt.language = if (tt.isLanguageAvailable(want) >= 0) want else java.util.Locale.UK
            tt.setOnUtteranceProgressListener(object : android.speech.tts.UtteranceProgressListener() {
                override fun onStart(id: String) { level(0.3) }
                override fun onDone(id: String) { level(0.0); utterances.remove(id); spokenId(id) }
                @Deprecated("old Android") override fun onError(id: String) { level(0.0); spokenId(id) }
                override fun onError(id: String, code: Int) { level(0.0); spokenId(id) }
                override fun onStop(id: String, interrupted: Boolean) { level(0.0); spokenId(id) }
                // each word as she says it: her mouth shapes follow its vowels (the phone's voice can't be listened to)
                override fun onRangeStart(id: String, start: Int, end: Int, frame: Int) {
                    val text = utterances[id] ?: return
                    if (start < 0 || end > text.length || start >= end) return
                    val o = JSObject(); o.put("w", text.substring(start, end)); notifyListeners("word", o)
                    level(0.25)
                }
            })
            phone = tt
            applyPhoneVoice()
            onReady(true)
        }
    }
    private fun level(v: Double) { val o = JSObject(); o.put("level", v); notifyListeners("level", o) }
    private fun spokenId(tag: String) { val o = JSObject(); o.put("id", tag.substringAfter(":").toIntOrNull() ?: 0); notifyListeners("spoken", o) }
    private fun applyPhoneVoice() {
        val t = phone ?: return
        t.setSpeechRate(voiceSpeed)
        if (phoneVoiceName.isNotEmpty()) t.voices?.firstOrNull { it.name == phoneVoiceName }?.let { t.voice = it }
    }

    // The phone's own voices for her language, for the Settings list (offline ones first)
    @PluginMethod
    fun phoneVoices(call: PluginCall) {
        phoneVoice { ok ->
            val arr = com.getcapacitor.JSArray()
            if (ok) {
                val lang = phone!!.voice?.locale?.language ?: "en"
                phone!!.voices.orEmpty().filter { it.locale.language == lang && !it.isNetworkConnectionRequired && !it.features.contains("notInstalled") }
                    .sortedBy { it.name }.take(8).forEach { v -> val o = JSObject(); o.put("name", v.name); o.put("locale", v.locale.toLanguageTag()); arr.put(o) }
            }
            val r = JSObject(); r.put("voices", arr); r.put("current", phone?.voice?.name ?: ""); call.resolve(r)
        }
    }

    @PluginMethod
    fun loadVoice(call: PluginCall) {
        val natural = call.getBoolean("natural", false) == true
        if (!natural) {
            useKokoro = false
            phoneVoice { ok -> if (ok) call.resolve() else call.reject("This phone has no voice installed") }
            return
        }
        voicePool.execute {
            try {
                if (tts == null) {
                    if (!voiceReady()) throw Exception("Her voice isn't downloaded yet")
                    val d = voiceDir().path
                    val kokoro = OfflineTtsKokoroModelConfig(model = "$d/model.int8.onnx", voices = "$d/voices.bin",
                        tokens = "$d/tokens.txt", dataDir = "$d/espeak-ng-data", lexicon = "$d/lexicon-gb-en.txt,$d/lexicon-us-en.txt")
                    val cfg = OfflineTtsConfig(model = OfflineTtsModelConfig(kokoro = kokoro, numThreads = maxOf(2, minOf(4, Runtime.getRuntime().availableProcessors() - 2)), debug = false, provider = "cpu"))
                    tts = OfflineTts(null, cfg)
                }
                startPlayer()
                useKokoro = true
                call.resolve()
            } catch (e: Throwable) { call.reject(e.message ?: "voice failed") }
        }
    }

    @PluginMethod
    fun setVoice(call: PluginCall) {
        voiceId = call.getInt("id", voiceId)!!
        voiceSpeed = (call.getFloat("speed", voiceSpeed) ?: voiceSpeed)
        phoneVoiceName = call.getString("phoneVoice", phoneVoiceName) ?: ""
        applyPhoneVoice()
        call.resolve()
    }

    // Queue a sentence. "spoken" fires with its id after it has been heard (or skipped by stopSpeaking).
    @PluginMethod
    fun speak(call: PluginCall) {
        val id = call.getInt("id", 0)!!
        val text = call.getString("text", "")!!
        val p = phone
        if (!useKokoro && p != null) {
            utterances["lyra:$id"] = text
            p.speak(text, android.speech.tts.TextToSpeech.QUEUE_ADD, null, "lyra:$id") // "spoken" comes from the listener
        } else {
            speakQueue.put(Pair(speakGen.get() * 100000 + id % 100000, text))
        }
        call.resolve()
    }

    @PluginMethod
    fun stopSpeaking(call: PluginCall) {
        try { phone?.stop() } catch (_: Exception) {}
        speakGen.incrementAndGet()
        speakQueue.clear()
        try { track?.pause(); track?.flush() } catch (_: Exception) {}
        call.resolve()
    }

    private fun startPlayer() {
        if (player != null) return
        player = Thread {
            while (true) {
                val (tagged, text) = speakQueue.take()
                val gen = tagged / 100000; val id = tagged % 100000
                val engineTts = tts
                if (gen == speakGen.get() && engineTts != null && text.isNotBlank()) {
                    try {
                        mark("voiceMaking", true)
                        val audio = engineTts.generate(text, voiceId, voiceSpeed)
                        mark("voiceMaking", false)
                        if (gen == speakGen.get()) play(audio.samples, audio.sampleRate, gen)
                    } catch (e: Throwable) { note("Her voice failed: ${e.message}") }
                }
                val o = JSObject(); o.put("id", id); notifyListeners("spoken", o)
            }
        }.also { it.isDaemon = true; it.start() }
    }

    private fun play(samples: FloatArray, rate: Int, gen: Int) {
        if (rate <= 0 || samples.isEmpty()) { note("Her voice made no sound for a sentence (the voice files may be incomplete)."); return }
        var t = track
        if (t == null || t.sampleRate != rate) {
            t?.release()
            t = AudioTrack.Builder()
                .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                .setAudioFormat(AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_FLOAT).setSampleRate(rate).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
                .setBufferSizeInBytes(AudioTrack.getMinBufferSize(rate, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_FLOAT) * 4)
                .setTransferMode(AudioTrack.MODE_STREAM).build()
            track = t
        }
        t!!.play()
        val step = rate / 20 // 50 ms pieces: the face moves with how loud each piece is
        var i = 0
        while (i < samples.size && gen == speakGen.get()) {
            val n = min(step, samples.size - i)
            var peak = 0f
            for (k in i until i + n) peak = maxOf(peak, abs(samples[k]))
            val o = JSObject(); o.put("level", peak.toDouble()); notifyListeners("level", o)
            t.write(samples, i, n, AudioTrack.WRITE_BLOCKING)
            i += n
        }
        val o = JSObject(); o.put("level", 0.0); notifyListeners("level", o)
    }

    // ---------------- phone things ----------------
    @PluginMethod
    fun dial(call: PluginCall) {
        val i = Intent(Intent.ACTION_DIAL, Uri.parse("tel:" + Uri.encode(call.getString("number", ""))))
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(i); call.resolve()
    }

    // A YouTube video: the YouTube app if it's there, else the browser.
    @PluginMethod
    fun openVideo(call: PluginCall) {
        val id = call.getString("id", "")!!
        val app = Intent(Intent.ACTION_VIEW, Uri.parse("vnd.youtube:$id")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        try { context.startActivity(app) }
        catch (_: Exception) { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://www.youtube.com/watch?v=$id")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
        call.resolve()
    }

    @PluginMethod
    fun openUrl(call: PluginCall) {
        context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(call.getString("url", ""))).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        call.resolve()
    }

    // Find a YouTube video without an account or key: read the search page and take the first real video.
    @PluginMethod
    fun findVideo(call: PluginCall) {
        val q = call.getString("q", "")!!
        netPool.execute {
            try {
                val c = URL("https://www.youtube.com/results?search_query=" + Uri.encode(q)).openConnection() as HttpURLConnection
                c.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/130 Mobile Safari/537.36")
                c.setRequestProperty("Accept-Language", "en")
                c.connectTimeout = 15000; c.readTimeout = 20000
                val html = c.inputStream.bufferedReader().readText()
                val m = Regex("\"videoRenderer\":\\{\"videoId\":\"([\\w-]{11})\".{0,600}?\"title\":\\{\"runs\":\\[\\{\"text\":\"((?:[^\"\\\\]|\\\\.)*)\"").find(html)
                    ?: Regex("\"videoId\":\"([\\w-]{11})\"").find(html)
                if (m == null) { call.reject("Nothing found"); return@execute }
                val r = JSObject()
                r.put("id", m.groupValues[1])
                r.put("title", if (m.groupValues.size > 2) m.groupValues[2].replace("\\u0026", "&").replace("\\\"", "\"") else "")
                call.resolve(r)
            } catch (e: Exception) { call.reject(e.message ?: "YouTube didn't answer") }
        }
    }

    // A photo she took: saved into the phone's Pictures, so it shows up in the gallery.
    @PluginMethod
    fun savePhoto(call: PluginCall) {
        try {
            val bytes = Base64.decode(call.getString("data", ""), Base64.DEFAULT)
            val name = "Lyra_" + java.text.SimpleDateFormat("yyyyMMdd_HHmmss", java.util.Locale.US).format(java.util.Date()) + ".jpg"
            val v = ContentValues()
            v.put(MediaStore.Images.Media.DISPLAY_NAME, name)
            v.put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg")
            if (Build.VERSION.SDK_INT >= 29) v.put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/Lyra")
            val uri = context.contentResolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, v) ?: throw Exception("No room for photos")
            context.contentResolver.openOutputStream(uri).use { it!!.write(bytes) }
            val r = JSObject(); r.put("name", name); call.resolve(r)
        } catch (e: Exception) { call.reject(e.message ?: "couldn't save the photo") }
    }

    @PluginMethod
    fun share(call: PluginCall) {
        val i = Intent(Intent.ACTION_SEND).setType("text/plain")
            .putExtra(Intent.EXTRA_SUBJECT, call.getString("title", "My story"))
            .putExtra(Intent.EXTRA_TEXT, call.getString("text", ""))
        context.startActivity(Intent.createChooser(i, "Send to…").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        call.resolve()
    }

    // ---------------- WordNet: an English dictionary on the phone (0.2.0) ----------------
    // Princeton WordNet 3.0 (free to share with its notice), trimmed to each word's three most-used meanings.
    // She reads meanings out ("what does serendipity mean?"), gives other words ("another word for happy"),
    // and checks spellings.
    private var wordnet: android.database.sqlite.SQLiteDatabase? = null
    private fun wn(): android.database.sqlite.SQLiteDatabase {
        wordnet?.let { return it }
        val f = File(context.filesDir, "wordnet-3.db")
        if (!f.exists()) {
            for (old in listOf("wordnet-1.db", "wordnet-2.db")) File(context.filesDir, old).delete()
            val tmp = File(context.filesDir, "wordnet.tmp")
            context.assets.open("wordnet.db").use { i -> FileOutputStream(tmp).use { o -> i.copyTo(o) } }
            tmp.renameTo(f)
        }
        return android.database.sqlite.SQLiteDatabase.openDatabase(f.path, null, android.database.sqlite.SQLiteDatabase.OPEN_READONLY).also { wordnet = it }
    }
    // "running" -> run, "babies" -> baby, "happier" -> happy: the forms WordNet keeps
    private fun lemmaOf(word: String): String? {
        val w = word.lowercase().trim().trim('.', ',', '!', '?', '"', '\'')
        val c = linkedSetOf(w)
        fun add(x: String) { if (x.length > 1) c.add(x) }
        if (w.endsWith("ies")) add(w.dropLast(3) + "y")
        if (w.endsWith("ied")) add(w.dropLast(3) + "y")
        if (w.endsWith("ier")) add(w.dropLast(3) + "y")
        if (w.endsWith("iest")) add(w.dropLast(4) + "y")
        if (w.endsWith("es")) add(w.dropLast(2))
        if (w.endsWith("s")) add(w.dropLast(1))
        for (suf in listOf("ing", "ed", "er", "est")) if (w.endsWith(suf)) {
            val stem = w.dropLast(suf.length)
            add(stem); add(stem + "e")
            if (stem.length > 2 && stem.last() == stem[stem.length - 2]) add(stem.dropLast(1)) // running -> run
        }
        val db = wn()
        val known = c.filter { x -> db.rawQuery("SELECT 1 FROM f WHERE lemma = ?", arrayOf(x)).use { it.moveToFirst() } }
        if (known.isEmpty()) return null
        // "running" is in WordNet too, but only as a football play: for -ing/-ed words a more common base word wins
        if (known.first() == w && (w.endsWith("ing") || w.endsWith("ed")) && known.size > 1) {
            val base = known.drop(1).maxByOrNull { used(it) }!!
            if (used(base) > used(w)) return base
        }
        return known.first()
    }
    // how often WordNet saw the word used (its SemCor counts): bigger = more common
    private fun used(word: String): Int =
        wn().rawQuery("SELECT freq FROM f WHERE lemma = ?", arrayOf(word)).use { if (it.moveToFirst()) it.getInt(0) else 0 }

    @PluginMethod
    fun lookUp(call: PluginCall) {
        val word = call.getString("word", "")!!
        netPool.execute {
            try {
                val lemma = lemmaOf(word)
                val r = JSObject()
                r.put("found", lemma != null)
                if (lemma != null) {
                    r.put("lemma", lemma)
                    val arr = com.getcapacitor.JSArray()
                    wn().rawQuery("SELECT pos, gloss, syns FROM w WHERE lemma = ? ORDER BY n", arrayOf(lemma)).use { q ->
                        while (q.moveToNext()) { val o = JSObject(); o.put("pos", q.getString(0)); o.put("gloss", q.getString(1)); o.put("syns", q.getString(2)); arr.put(o) }
                    }
                    r.put("senses", arr)
                }
                call.resolve(r)
            } catch (e: Exception) { call.reject(e.message ?: "dictionary failed") }
        }
    }

    // Unusual words in what they said (long, and rarely used), with their main meaning. Used to tell "what is a
    // sextant?" (the dictionary) from "what is a good film?" (a chat). (0.2.0 also passed these meanings to the
    // brain: it made her repeat the definition instead of answering, so that was taken out.)
    @PluginMethod
    fun rareWords(call: PluginCall) {
        val text = call.getString("text", "")!!
        netPool.execute {
            val arr = com.getcapacitor.JSArray()
            try {
                val seen = HashSet<String>()
                for (raw in Regex("[A-Za-z][A-Za-z'-]{5,}").findAll(text).map { it.value.lowercase() }) {
                    if (!seen.add(raw) || arr.length() >= 3) continue
                    val lemma = lemmaOf(raw) ?: continue
                    // unusual = hardly ever used, with few meanings ("sextant", "serendipity")
                    var rare = false
                    wn().rawQuery("SELECT freq, senses FROM f WHERE lemma = ?", arrayOf(lemma)).use { if (it.moveToFirst()) rare = it.getInt(0) <= 1 && it.getInt(1) <= 3 }
                    if (!rare) continue
                    wn().rawQuery("SELECT gloss FROM w WHERE lemma = ? ORDER BY n LIMIT 1", arrayOf(lemma)).use {
                        if (it.moveToFirst()) { val o = JSObject(); o.put("word", raw); o.put("gloss", it.getString(0)); arr.put(o) }
                    }
                }
            } catch (_: Exception) { }
            val r = JSObject(); r.put("words", arr); call.resolve(r)
        }
    }

    // ---------------- her face as a floating bubble while the app is in the background ----------------
    // ---------------- other apps (0.4.0): only the ones a helper allowed in Settings are opened ----------------
    @PluginMethod
    fun listApps(call: PluginCall) {
        val pm = context.packageManager
        val i = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        val seen = HashSet<String>(); val arr = com.getcapacitor.JSArray()
        for (r in pm.queryIntentActivities(i, 0)) {
            val p = r.activityInfo.packageName
            if (!seen.add(p) || p == context.packageName) continue
            arr.put(JSObject().put("package", p).put("name", r.loadLabel(pm).toString()))
        }
        call.resolve(JSObject().put("apps", arr))
    }

    @PluginMethod
    fun openApp(call: PluginCall) {
        val i = context.packageManager.getLaunchIntentForPackage(call.getString("package", "")!!)
        if (i == null) { call.reject("That app isn't on this phone"); return }
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(i)
        call.resolve()
    }

    // ---------------- their messages (NotifyService), from the allowed apps only ----------------
    @PluginMethod
    fun notificationAccess(call: PluginCall) {
        val flat = android.provider.Settings.Secure.getString(context.contentResolver, "enabled_notification_listeners")
        call.resolve(JSObject().put("granted", flat != null && flat.contains(context.packageName)))
    }

    @PluginMethod
    fun askNotificationAccess(call: PluginCall) {
        context.startActivity(Intent(android.provider.Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        call.resolve()
    }

    @PluginMethod
    fun setMessageApps(call: PluginCall) {
        val a = call.getArray("packages") ?: com.getcapacitor.JSArray()
        NotifyService.setAllowed(context, (0 until a.length()).map { a.optString(it) }.toSet())
        call.resolve()
    }

    @PluginMethod
    fun messages(call: PluginCall) {
        call.resolve(JSObject().put("items", com.getcapacitor.JSArray(NotifyService.recent(context).toString())))
    }

    // ---------------- something shared to her with Android's Share button ----------------
    @PluginMethod
    fun getShared(call: PluginCall) {
        val got = sharedFrom(activity.intent)
        if (got != null) activity.intent = Intent() // taken: not handed over twice
        call.resolve(got ?: JSObject())
    }

    override fun handleOnNewIntent(intent: Intent) {
        super.handleOnNewIntent(intent)
        sharedFrom(intent)?.let { notifyListeners("shared", it, true) }
    }

    private fun sharedFrom(intent: Intent?): JSObject? {
        if (intent == null || intent.action != Intent.ACTION_SEND) return null
        val o = JSObject()
        intent.getStringExtra(Intent.EXTRA_TEXT)?.let { o.put("text", it) }
        intent.getStringExtra(Intent.EXTRA_SUBJECT)?.let { o.put("subject", it) }
        @Suppress("DEPRECATION") val uri = intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)
        if (uri != null) try {
            context.contentResolver.openInputStream(uri)?.use { inp ->
                val bytes = inp.readBytes()
                if (bytes.size < 12_000_000) { o.put("image", Base64.encodeToString(bytes, Base64.NO_WRAP)); o.put("mime", intent.type ?: "image/jpeg") }
            }
        } catch (e: Exception) { o.put("error", e.message) }
        return o
    }

    @PluginMethod
    fun bubbleAllowed(call: PluginCall) {
        val r = JSObject(); r.put("allowed", Build.VERSION.SDK_INT < 23 || android.provider.Settings.canDrawOverlays(context)); call.resolve(r)
    }
    @PluginMethod
    fun askBubblePermission(call: PluginCall) {
        val i = Intent(android.provider.Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + context.packageName)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(i); call.resolve()
    }
    @PluginMethod
    fun bubble(call: PluginCall) {
        when (call.getString("do", "hide")) {
            "show" -> BubbleService.send(context, BubbleService.ACTION_SHOW)
            "hide" -> BubbleService.send(context, BubbleService.ACTION_HIDE)
            else -> BubbleService.stop(context)
        }
        call.resolve()
    }

    @PluginMethod
    fun keepAwake(call: PluginCall) {
        val on = call.getBoolean("on", false) == true
        activity.runOnUiThread {
            if (on) activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            else activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            call.resolve()
        }
    }
}
