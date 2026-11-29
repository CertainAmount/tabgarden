/* Lossless JPEG crop / rotate / flip for "Crop and Rotate JPG" (WebAssembly).
 *
 * A thin wrapper around the Independent JPEG Group's libjpeg 10 (jpegsrc.v10) and its transupp.c, the code behind
 * jpegtran: the file's DCT coefficients are read, moved and written again; nothing is decoded to pixels or
 * compressed again. Only the critical parameters are written (frame, tables, coefficients, and the JFIF / Adobe
 * marker libjpeg writes itself); every APPn and COM marker of the input is left out here, because the page's worker
 * (src/crop-worker.js) decides which metadata goes back into the file and puts it in after this has run.
 *
 * Interface (no bindings generator; all numbers are 32-bit):
 *   tg_alloc(n) -> pointer, tg_free(p)
 *   tg_run(ptr, n, xform, crop, x, y, w, h) -> 0 or a status below. xform is a JXFORM_CODE (0 none, 1 flip_h,
 *     2 flip_v, 3 transpose, 4 transverse, 5 rot_90, 6 rot_180, 7 rot_270); partial iMCUs at an edge that would
 *     have to move are always trimmed (jpegtran -trim). With crop = 1, (x, y, w, h) is in the transformed image and
 *     the top-left corner is moved down to the iMCU grid (jpegtran -crop WxH+X+Y).
 *   tg_out_ptr(), tg_out_len(), tg_out_w(), tg_out_h(), tg_info(i) after a run.
 *   tg_header(ptr, n) -> 0 or status; then tg_info(i): 0 width, 1 height, 2 components, 3 iMCU width,
 *     4 iMCU height (as stored, before any transform), 5 progressive, 6 colour space (J_COLOR_SPACE),
 *     7 arithmetic coded, 8 data precision.
 * One import: env.tg_fail(status, libjpeg message code) is called on a fatal error and must not return (the
 * worker throws a JavaScript exception from it and drops this instance). Corrupt-data warnings are fatal too, so
 * a damaged file never gives a "result".
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "jpeglib.h"
#include "transupp.h"

#define EXPORT(name) __attribute__((export_name(#name)))
__attribute__((import_module("env"), import_name("tg_fail"))) void tg_fail(int status, int code);

enum { ST_OK = 0, ST_FATAL = 1, ST_WARNING = 2, ST_CROP = 3, ST_ARGS = 4 };

static unsigned char *out_buf = NULL;
static unsigned long out_len = 0;
static int info[16];

static void err_exit(j_common_ptr c) { tg_fail(ST_FATAL, c->err->msg_code); abort(); }
static void err_emit(j_common_ptr c, int level) { if (level < 0) { tg_fail(ST_WARNING, c->err->msg_code); abort(); } }
static void err_output(j_common_ptr c) { (void)c; }

EXPORT(tg_alloc) void *tg_alloc(int n) { return malloc((size_t)n); }
EXPORT(tg_free) void tg_free(void *p) { free(p); }
EXPORT(tg_out_ptr) unsigned char *tg_out_ptr(void) { return out_buf; }
EXPORT(tg_out_len) int tg_out_len(void) { return (int)out_len; }
EXPORT(tg_info) int tg_info(int i) { return (i >= 0 && i < 16) ? info[i] : -1; }

static void setup_err(struct jpeg_error_mgr *jerr) {
  jpeg_std_error(jerr);
  jerr->error_exit = err_exit;
  jerr->emit_message = err_emit;
  jerr->output_message = err_output;
}

static void header_info(struct jpeg_decompress_struct *s) {
  memset(info, 0, sizeof info);
  info[0] = (int)s->image_width; info[1] = (int)s->image_height; info[2] = s->num_components;
  /* the same iMCU rule as jtransform_request_workspace (one component: one block) */
  if (s->num_components == 1) { info[3] = s->min_DCT_h_scaled_size; info[4] = s->min_DCT_v_scaled_size; }
  else { info[3] = s->max_h_samp_factor * s->min_DCT_h_scaled_size; info[4] = s->max_v_samp_factor * s->min_DCT_v_scaled_size; }
  info[5] = s->progressive_mode ? 1 : 0; info[6] = (int)s->jpeg_color_space; info[7] = s->arith_code ? 1 : 0;
  info[8] = s->data_precision;
}

EXPORT(tg_header) int tg_header(const unsigned char *p, int n) {
  struct jpeg_decompress_struct s; struct jpeg_error_mgr jerr;
  s.err = &jerr; setup_err(&jerr);
  jpeg_create_decompress(&s);
  jpeg_mem_src(&s, p, (unsigned long)n);
  jpeg_read_header(&s, TRUE);
  jpeg_calc_output_dimensions(&s); /* fills min_DCT_*_scaled_size at scale 1/1 */
  header_info(&s);
  jpeg_destroy_decompress(&s);
  return ST_OK;
}

EXPORT(tg_run) int tg_run(unsigned char *p, int n, int xform, int crop, int x, int y, int w, int h) {
  struct jpeg_decompress_struct src; struct jpeg_compress_struct dst;
  struct jpeg_error_mgr jerr_s, jerr_d;
  jpeg_transform_info t;
  jvirt_barray_ptr *src_coefs, *dst_coefs;

  if (xform < 0 || xform > 7 || (crop && (x < 0 || y < 0 || w <= 0 || h <= 0))) return ST_ARGS;
  if (out_buf) { free(out_buf); out_buf = NULL; out_len = 0; }

  src.err = &jerr_s; setup_err(&jerr_s);
  jpeg_create_decompress(&src);
  dst.err = &jerr_d; setup_err(&jerr_d);
  jpeg_create_compress(&dst);

  memset(&t, 0, sizeof t);
  t.transform = (JXFORM_CODE)xform;
  t.perfect = FALSE;
  t.trim = TRUE;
  t.force_grayscale = FALSE;
  t.crop = crop ? TRUE : FALSE;
  if (crop) {
    t.crop_xoffset = (JDIMENSION)x; t.crop_xoffset_set = JCROP_POS;
    t.crop_yoffset = (JDIMENSION)y; t.crop_yoffset_set = JCROP_POS;
    t.crop_width = (JDIMENSION)w; t.crop_width_set = JCROP_POS;
    t.crop_height = (JDIMENSION)h; t.crop_height_set = JCROP_POS;
  }

  jpeg_mem_src(&src, p, (unsigned long)n);
  jpeg_read_header(&src, TRUE);
  if (!jtransform_request_workspace(&src, &t)) { jpeg_destroy_compress(&dst); jpeg_destroy_decompress(&src); return ST_CROP; }
  src_coefs = jpeg_read_coefficients(&src);
  jpeg_copy_critical_parameters(&src, &dst);
  dst_coefs = jtransform_adjust_parameters(&src, &dst, src_coefs, &t);
  dst.optimize_coding = TRUE; /* jpegtran -optimize: same coefficients, smaller Huffman code */

  jpeg_mem_dest(&dst, &out_buf, &out_len);
  jpeg_write_coefficients(&dst, dst_coefs);
  jtransform_execute_transform(&src, &dst, src_coefs, &t);
  jpeg_finish_compress(&dst);
  memset(info, 0, sizeof info);
  info[0] = (int)t.output_width; info[1] = (int)t.output_height; /* what the SOF says (jpeg_width in libjpeg 9+) */
  info[2] = (int)t.x_crop_offset * t.iMCU_sample_width; info[3] = (int)t.y_crop_offset * t.iMCU_sample_height;
  info[4] = t.iMCU_sample_width; info[5] = t.iMCU_sample_height;
  jpeg_destroy_compress(&dst);
  (void)jpeg_finish_decompress(&src);
  jpeg_destroy_decompress(&src);
  return ST_OK;
}

EXPORT(tg_out_w) int tg_out_w(void) { return info[0]; }
EXPORT(tg_out_h) int tg_out_h(void) { return info[1]; }
