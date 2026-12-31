// The memory of a contract never grows: the node gives all of it at the start.
unsigned thruput_memory_pages(unsigned index) {
  (void)index;
  extern char __memory_size[];
  return (unsigned)__memory_size >> 16;
}

unsigned thruput_memory_grow(unsigned index, unsigned pages) {
  (void)index;
  (void)pages;
  return ~0u;
}

void *memcpy(void *to, const void *from, unsigned size) {
  unsigned char *t = to;
  const unsigned char *f = from;
  if ((((unsigned)t | (unsigned)f) & 3) == 0) {
    for (; size >= 4; size -= 4, t += 4, f += 4) *(unsigned *)t = *(const unsigned *)f;
  }
  while (size--) *t++ = *f++;
  return to;
}

void *memmove(void *to, const void *from, unsigned size) {
  unsigned char *t = to;
  const unsigned char *f = from;
  if (t <= f || t >= f + size) return memcpy(to, from, size);
  while (size--) t[size] = f[size];
  return to;
}

void *memset(void *to, int byte, unsigned size) {
  unsigned char *t = to;
  unsigned word = (unsigned char)byte * 0x01010101u;
  if (((unsigned)t & 3) == 0) {
    for (; size >= 4; size -= 4, t += 4) *(unsigned *)t = word;
  }
  while (size--) *t++ = (unsigned char)byte;
  return to;
}
