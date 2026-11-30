#pragma once

#include <cstddef>

class Preferences {
public:
    bool begin(const char* name);
    bool isKey(const char* key);
    std::size_t getBytes(const char* key, void* value, std::size_t size);
    std::size_t putBytes(const char* key, const void* value, std::size_t size);
    bool remove(const char* key);
};
