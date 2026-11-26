#include "ymfm_opl.h"
#include "ymfm_opn.h"
#include <cmath>
#include <cstdint>
#include <new>

#if defined(_WIN32)
#define RACHANA_AUDIO_EXPORT extern "C" __declspec(dllexport)
#else
#define RACHANA_AUDIO_EXPORT extern "C" __attribute__((visibility("default")))
#endif

namespace RachanaAudio {

class ChipEngine {
public:
    virtual ~ChipEngine() = default;
    virtual void write(uint32_t address, uint32_t value) = 0;
    virtual void render(float* output, uint32_t frames) = 0;
};

template<class Chip> class YamahaEngine final : public ChipEngine {
public:
    YamahaEngine(uint32_t clock, double sampleRate) : chip(this->interface), ratio(this->chip.sample_rate(clock) / sampleRate) { this->chip.reset(); }

    void write(uint32_t address, uint32_t value) override {
        const uint32_t port = (address >> 8) * 2;
        this->chip.write(port, address & 255);
        this->chip.write(port + 1, value & 255);
    }

    void render(float* output, uint32_t frames) override {
        for (uint32_t idx = 0; idx < frames; idx++) {
            while (this->phase >= 1) {
                this->previous = this->next;
                this->chip.generate(&this->next);
                this->phase -= 1;
            }
            for (uint32_t channel = 0; channel < 2; channel++) output[idx * 2 + channel] = static_cast<float>((this->previous.data[channel] + (this->next.data[channel] - this->previous.data[channel]) * this->phase) / 32768.0);
            this->phase += this->ratio;
        }
    }

private:
    ymfm::ymfm_interface interface;
    Chip chip;
    typename Chip::output_data previous {};
    typename Chip::output_data next {};
    double ratio;
    double phase = 1;
};

}

RACHANA_AUDIO_EXPORT RachanaAudio::ChipEngine* rachana_ymfm_create(uint32_t kind, double sampleRate) {
    if (!std::isfinite(sampleRate) || sampleRate < 8000 || sampleRate > 192000) return nullptr;
    if (kind == 1) return new (std::nothrow) RachanaAudio::YamahaEngine<ymfm::ym2612>(7670454, sampleRate);
    if (kind == 2) return new (std::nothrow) RachanaAudio::YamahaEngine<ymfm::ymf262>(14318180, sampleRate);
    return nullptr;
}

RACHANA_AUDIO_EXPORT void rachana_ymfm_destroy(RachanaAudio::ChipEngine* engine) { delete engine; }
RACHANA_AUDIO_EXPORT void rachana_ymfm_write(RachanaAudio::ChipEngine* engine, uint32_t address, uint32_t value) { if (engine && address <= 511 && value <= 255) engine->write(address, value); }
RACHANA_AUDIO_EXPORT void rachana_ymfm_render(RachanaAudio::ChipEngine* engine, float* output, uint32_t frames) { if (engine && output && frames <= 4096) engine->render(output, frames); }
