package com.lyra.local

// Her small mind, pages-lyra (a friend's Pythia 410M, trained to talk like Lyra), through llama.cpp (lyra_llama.cpp).
// It's a text continuer: it reads the conversation as "Person: …\nLyra: …" lines and writes her next line.
class LlamaBrain private constructor(private var handle: Long) {
    interface Sink { fun piece(bytes: ByteArray): Boolean }

    companion object {
        const val HEADER = "A conversation with Lyra, a warm and patient companion.\n\n" // the same as in training
        init { System.loadLibrary("lyrallama") }
        @JvmStatic private external fun load(path: String, threads: Int, nctx: Int): Long
        @JvmStatic private external fun free(h: Long)
        @JvmStatic private external fun reply(h: Long, prompt: ByteArray, maxTokens: Int, temp: Float, sink: Sink): ByteArray?

        fun open(path: String, threads: Int): LlamaBrain {
            val h = load(path, threads, 2048)
            if (h == 0L) throw Exception("Her small mind wouldn't open")
            return LlamaBrain(h)
        }
    }

    // the conversation so far: (true = her line)
    val turns = ArrayList<Pair<Boolean, String>>()

    private fun past(): StringBuilder {
        val sb = StringBuilder(HEADER)
        for ((her, t) in turns.takeLast(12)) sb.append(if (her) "Lyra: " else "Person: ").append(oneLine(t)).append('\n')
        return sb
    }

    // read the conversation so far while nobody is waiting (0.3.0 emulator: the first reply took 18 s without this)
    fun warm() {
        reply(handle, past().append("Person:").toString().toByteArray(Charsets.UTF_8), 1, 0.4f, object : Sink {
            override fun piece(bytes: ByteArray) = false
        })
    }

    fun say(text: String, maxTokens: Int, onPiece: (String) -> Unit): String {
        val sb = past()
        sb.append("Person: ").append(oneLine(text)).append("\nLyra:")
        val out = reply(handle, sb.toString().toByteArray(Charsets.UTF_8), maxTokens, 0.4f, object : Sink {
            override fun piece(bytes: ByteArray): Boolean { onPiece(String(bytes, Charsets.UTF_8)); return true }
        }) ?: throw Exception("she lost her train of thought")
        val r = String(out, Charsets.UTF_8).trim()
        turns.add(false to text); turns.add(true to r)
        while (turns.size > 24) turns.removeAt(0)
        return r
    }

    private fun oneLine(t: String) = t.replace(Regex("\\s+"), " ").trim()

    fun close() { if (handle != 0L) { free(handle); handle = 0L } }
}
