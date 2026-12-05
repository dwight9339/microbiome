/* collision_test - actors with colliders walk round each other, not through.
 *
 *   collision_test tests-collision.mbp
 *
 * Runs each scene of tests/packs/collision (see its pack.yaml) for a minute
 * of game time. Throughout, no two footprints may overlap and every actor
 * stays in its lane. At the end, each walker must have got where it was
 * going: past the other walker, round the sitter, or, when its spot is
 * taken, right next to whoever took it. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "mb/mb.h"

static mb_engine_t eng;

static unsigned char *read_file(const char *path, size_t *size) {
    FILE *f = fopen(path, "rb");
    if (!f) return NULL;
    fseek(f, 0, SEEK_END);
    long n = ftell(f);
    fseek(f, 0, SEEK_SET);
    unsigned char *buf = n > 0 ? malloc((size_t)n) : NULL;
    if (buf && fread(buf, 1, (size_t)n, f) != (size_t)n) { free(buf); buf = NULL; }
    fclose(f);
    *size = (size_t)n;
    return buf;
}

static int failures;

static void fail(int scene, const char *msg, const mb_actor_info_t *a) {
    failures++;
    printf("FAIL: scene %d: %s (%s #%d at %d,%d, %s)\n", scene, msg, a->name, a->id, a->x, a->y, a->state);
}

/* Both footprints are 12x6, so feet closer than the 24x12 ellipse overlap.
 * Positions are whole px, so allow 1 px of rounding on each axis. */
#define HALF_W 11
#define HALF_D 5

static bool overlapping(const mb_actor_info_t *a, const mb_actor_info_t *b) {
    long dx = a->x - b->x, dy = a->y - b->y;
    return dx * dx * HALF_D * HALF_D + dy * dy * HALF_W * HALF_W < (long)HALF_W * HALF_W * HALF_D * HALF_D;
}

static int find(const char *name, int nth, mb_actor_info_t *out) {
    for (int i = 0; i < mb_actor_count(&eng); i++) {
        if (mb_actor_info(&eng, i, out) && !strcmp(out->name, name) && nth-- == 0) return 1;
    }
    return 0;
}

static void run(const void *pack, size_t size, int scene) {
    mb_err_t err = mb_engine_init(&eng, pack, size, &(mb_config_t){
        .width = 200, .height = 40, .scale = 1, .format = MB_PIXFMT_XRGB8888, .seed = 1});
    if (err) { fprintf(stderr, "collision_test: %s\n", mb_err_str(err)); exit(2); }
    mb_var_pin(&eng, mb_var_find(&eng, "scene"), scene);

    int worst = 0;
    for (int t = 0; t < 60000; t += 50) {
        mb_engine_update(&eng, 50, 0);
        int n = mb_actor_count(&eng);
        if (n > worst) worst = n;
        for (int i = 0; i < n; i++) {
            mb_actor_info_t a, b;
            if (!mb_actor_info(&eng, i, &a)) continue;
            if (a.y < 5 || a.y > 35) fail(scene, "left its lane", &a);
            for (int j = i + 1; j < n; j++) {
                if (mb_actor_info(&eng, j, &b) && overlapping(&a, &b)) {
                    printf("  t=%d ms: %s #%d at %d,%d\n", t, b.name, b.id, b.x, b.y);
                    fail(scene, "footprints overlap", &a);
                    return;
                }
            }
        }
    }

    mb_actor_info_t a, b;
    switch (scene) {
    case 1:
        if (worst != 2) { printf("FAIL: scene 1: %d actors spawned, want 2\n", worst); failures++; return; }
        find("eastbound", 0, &a);
        find("westbound", 0, &b);
        if (a.x < 178 || strcmp(a.state, "stay")) fail(scene, "didn't get past to the east", &a);
        if (b.x > 22 || strcmp(b.state, "stay")) fail(scene, "didn't get past to the west", &b);
        break;
    case 2:
        if (worst != 2) { printf("FAIL: scene 2: %d actors spawned, want 2\n", worst); failures++; return; }
        find("eastbound", 0, &a);
        find("sitter", 0, &b);
        if (a.x < 178 || strcmp(a.state, "stay")) fail(scene, "didn't get round the sitter", &a);
        if (b.x != 100 || b.y != 20) fail(scene, "the sitter was pushed", &b);
        break;
    case 3: {
        if (worst != 2) { printf("FAIL: scene 3: %d actors spawned, want 2\n", worst); failures++; return; }
        find("eastbound", 0, &a);
        find("eastbound", 1, &b);
        mb_actor_info_t *first = a.x > b.x ? &a : &b, *second = a.x > b.x ? &b : &a;
        if (first->x < 178) fail(scene, "the first didn't reach the spot", first);
        if (second->x < 164 || strcmp(second->state, "stay"))
            fail(scene, "the second didn't stop next to the first", second);
        break;
    }
    }
}

int main(int argc, char **argv) {
    if (argc < 2) { fprintf(stderr, "usage: collision_test PACK\n"); return 2; }
    size_t size;
    unsigned char *pack = read_file(argv[1], &size);
    if (!pack) { fprintf(stderr, "collision_test: cannot read %s\n", argv[1]); return 2; }
    for (int scene = 1; scene <= 3; scene++) run(pack, size, scene);
    free(pack);
    if (failures) { printf("%d failure(s)\n", failures); return 1; }
    printf("collision_test: ok\n");
    return 0;
}
