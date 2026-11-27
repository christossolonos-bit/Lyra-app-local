// The bridge between the app and llama.cpp for her small mind (pages-lyra).
// The app sends the whole conversation as text each turn ("Person: ...\nLyra:"); the part that's the same as last
// turn is kept in memory, so only the new lines are read. She writes one line, and it streams back piece by piece.
#include <jni.h>
#include <android/log.h>
#include <string>
#include <vector>
#include <algorithm>
#include "llama.h"

#define LOG(...) __android_log_print(ANDROID_LOG_INFO, "LyraLlama", __VA_ARGS__)

struct Mind {
    llama_model *model = nullptr;
    llama_context *ctx = nullptr;
    const llama_vocab *vocab = nullptr;
    std::vector<llama_token> seen; // what's already in her memory
    int nctx = 0;
};

static void quiet(ggml_log_level level, const char *text, void *) {
    if (level == GGML_LOG_LEVEL_ERROR) __android_log_print(ANDROID_LOG_WARN, "LyraLlama", "%s", text);
}

// how many bytes at the start of s are whole UTF-8 characters (a piece can end halfway through one)
static size_t whole(const std::string &s) {
    size_t i = s.size(), back = 0;
    while (i > 0 && back < 4) {
        unsigned char c = (unsigned char)s[i - 1];
        if ((c & 0xC0) == 0x80) { i--; back++; continue; }
        size_t need = c >= 0xF0 ? 4 : c >= 0xE0 ? 3 : c >= 0xC0 ? 2 : 1;
        return (back + 1 >= need) ? s.size() : i - 1;
    }
    return s.size();
}

extern "C" JNIEXPORT jlong JNICALL
Java_com_lyra_local_LlamaBrain_load(JNIEnv *env, jclass, jstring jpath, jint threads, jint nctx) {
    llama_log_set(quiet, nullptr);
    llama_backend_init();
    const char *path = env->GetStringUTFChars(jpath, nullptr);
    llama_model_params mp = llama_model_default_params();
    mp.n_gpu_layers = 0;
    llama_model *model = llama_model_load_from_file(path, mp);
    env->ReleaseStringUTFChars(jpath, path);
    if (!model) return 0;
    llama_context_params cp = llama_context_default_params();
    cp.n_ctx = nctx; cp.n_batch = 256; cp.n_ubatch = 256;
    cp.n_threads = threads; cp.n_threads_batch = threads;
    llama_context *ctx = llama_init_from_model(model, cp);
    if (!ctx) { llama_model_free(model); return 0; }
    auto *m = new Mind();
    m->model = model; m->ctx = ctx; m->vocab = llama_model_get_vocab(model); m->nctx = nctx;
    LOG("pages-lyra loaded, %d threads, context %d", threads, nctx);
    return (jlong)m;
}

extern "C" JNIEXPORT void JNICALL
Java_com_lyra_local_LlamaBrain_free(JNIEnv *, jclass, jlong h) {
    auto *m = (Mind *)h;
    if (!m) return;
    llama_free(m->ctx); llama_model_free(m->model);
    delete m;
}

// prompt: UTF-8 bytes. sink.piece(byte[]) gets her words as they come and returns false to stop her.
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_lyra_local_LlamaBrain_reply(JNIEnv *env, jclass, jlong h, jbyteArray jprompt, jint maxTokens, jfloat temp, jobject sink) {
    auto *m = (Mind *)h;
    jsize plen = env->GetArrayLength(jprompt);
    std::string prompt(plen, '\0');
    env->GetByteArrayRegion(jprompt, 0, plen, (jbyte *)prompt.data());

    std::vector<llama_token> toks(prompt.size() + 16);
    int n = llama_tokenize(m->vocab, prompt.c_str(), (int)prompt.size(), toks.data(), (int)toks.size(), true, false);
    if (n < 0) { toks.resize(-n); n = llama_tokenize(m->vocab, prompt.c_str(), (int)prompt.size(), toks.data(), (int)toks.size(), true, false); }
    toks.resize(std::max(n, 0));
    int room = m->nctx - maxTokens - 8;
    if ((int)toks.size() > room) toks.erase(toks.begin(), toks.end() - room); // too long: keep the most recent part

    // keep what's the same as last time; read only the rest (always re-read the last token, for fresh odds)
    size_t same = 0;
    while (same < m->seen.size() && same < toks.size() && m->seen[same] == toks[same]) same++;
    if (same >= toks.size()) same = toks.size() - 1;
    llama_memory_t mem = llama_get_memory(m->ctx);
    llama_memory_seq_rm(mem, 0, (llama_pos)same, -1);
    m->seen.assign(toks.begin(), toks.begin() + same);
    for (size_t i = same; i < toks.size(); i += 256) {
        int len = (int)std::min<size_t>(256, toks.size() - i);
        if (llama_decode(m->ctx, llama_batch_get_one(toks.data() + i, len)) != 0) { m->seen.clear(); llama_memory_clear(mem, true); return nullptr; }
        m->seen.insert(m->seen.end(), toks.begin() + i, toks.begin() + i + len);
    }

    llama_sampler *s = llama_sampler_chain_init(llama_sampler_chain_default_params());
    llama_sampler_chain_add(s, llama_sampler_init_penalties(llama_vocab_n_tokens(m->vocab), 64, 1.15f, 0.0f, 0.0f));
    llama_sampler_chain_add(s, llama_sampler_init_top_k(40));
    llama_sampler_chain_add(s, llama_sampler_init_top_p(0.9f, 1));
    llama_sampler_chain_add(s, llama_sampler_init_temp(temp));
    llama_sampler_chain_add(s, llama_sampler_init_dist(LLAMA_DEFAULT_SEED));

    jclass sc = env->GetObjectClass(sink);
    jmethodID piece = env->GetMethodID(sc, "piece", "([B)Z");
    std::string out, pending;
    char buf[256];
    for (int i = 0; i < maxTokens; i++) {
        llama_token t = llama_sampler_sample(s, m->ctx, -1);
        if (llama_vocab_is_eog(m->vocab, t)) break;
        int k = llama_token_to_piece(m->vocab, t, buf, sizeof buf, 0, false);
        std::string p = k > 0 ? std::string(buf, k) : std::string();
        // she speaks one line; a new line means she's about to write the person's part
        size_t nl = p.find('\n');
        bool last = nl != std::string::npos;
        if (last) p = p.substr(0, nl);
        if (last && out.empty() && p.find_first_not_of(' ') == std::string::npos) last = false; // a blank start: carry on
        out += p; pending += p;
        size_t w = whole(pending);
        if (w > 0) {
            jbyteArray b = env->NewByteArray((jsize)w);
            env->SetByteArrayRegion(b, 0, (jsize)w, (const jbyte *)pending.data());
            bool go = env->CallBooleanMethod(sink, piece, b);
            env->DeleteLocalRef(b);
            pending.erase(0, w);
            if (!go) break;
        }
        if (last) break;
        if (llama_decode(m->ctx, llama_batch_get_one(&t, 1)) != 0) break;
        m->seen.push_back(t);
    }
    llama_sampler_free(s);
    jbyteArray r = env->NewByteArray((jsize)out.size());
    env->SetByteArrayRegion(r, 0, (jsize)out.size(), (const jbyte *)out.data());
    return r;
}
