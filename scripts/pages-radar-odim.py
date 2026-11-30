"""Convert an OPERA ODIM HDF5 maximum-reflectivity composite for Pages."""

from datetime import datetime
from math import isfinite
import re
import sys

import numpy as np
from osgeo import gdal, osr


def decode(source_path, target_path, expected_time):
    gdal.UseExceptions()
    container = gdal.Open(source_path)
    metadata = container.GetMetadata()
    if metadata.get("what_object") != "COMP":
        raise ValueError("ODIM file is not an OPERA composite")

    nominal = datetime.strptime(metadata["what_date"] + metadata["what_time"], "%Y%m%d%H%M%S")
    if nominal.strftime("%Y-%m-%dT%H:%M:%SZ") != expected_time:
        raise ValueError("ODIM nominal time does not match the source filename")

    data_key = next(
        key for key, value in metadata.items()
        if re.fullmatch(r"dataset\d+_data\d+_what_quantity", key) and value == "DBZH"
    )
    dataset, band, _, _ = data_key.split("_")
    if metadata.get(f"{dataset}_what_product") != "MAX":
        raise ValueError("ODIM DBZH band is not a maximum-reflectivity composite")

    raster = gdal.Open(f'HDF5:"{source_path}"://{dataset}/{band}/data')
    cols, rows = int(metadata["where_xsize"]), int(metadata["where_ysize"])
    if (cols, rows) != (raster.RasterXSize, raster.RasterYSize) or not 0 < cols * rows <= 20_000_000:
        raise ValueError("Invalid ODIM grid dimensions")
    projection = metadata["where_projdef"]
    if not re.fullmatch(r"\+[-\w.+= ]+", projection) or "+proj=laea" not in projection.split():
        raise ValueError("Unexpected OPERA projection")
    geographic = osr.SpatialReference()
    geographic.ImportFromEPSG(4326)
    geographic.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    projected = osr.SpatialReference()
    projected.ImportFromProj4(projection)
    projected.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    transform = osr.CoordinateTransformation(geographic, projected)
    origin_x, origin_y, _ = transform.TransformPoint(float(metadata["where_UL_lon"]), float(metadata["where_UL_lat"]))
    dx, dy = float(metadata["where_xscale"]), float(metadata["where_yscale"])
    if not all(isfinite(n) for n in (origin_x, origin_y, dx, dy)) or not (dx > 0 and dy > 0):
        raise ValueError("Invalid ODIM grid geometry")

    scale = float(metadata[f"{dataset}_{band}_what_gain"])
    offset = float(metadata[f"{dataset}_{band}_what_offset"])
    nodata = float(metadata[f"{dataset}_{band}_what_nodata"])
    undetect = float(metadata[f"{dataset}_{band}_what_undetect"])
    if not all(isfinite(n) for n in (scale, offset)) or scale <= 0:
        raise ValueError("Invalid ODIM reflectivity calibration")
    raw = raster.ReadAsArray()
    dbz = raw.astype(np.float32) * scale + offset
    dbz[raw == undetect] = np.nan
    dbz[raw == nodata] = -9999000.0

    result = gdal.GetDriverByName("GTiff").Create(
        target_path, cols, rows, 1, gdal.GDT_Float32,
        options=["TILED=YES", "COMPRESS=DEFLATE", "PREDICTOR=3"],
    )
    result.SetGeoTransform((origin_x, dx, 0, origin_y, 0, -dy))
    result.SetSpatialRef(projected)
    result.SetMetadata({
        "date": nominal.strftime("%Y%m%d"),
        "time": nominal.strftime("%H%M%S"),
        "object": "COMP",
        "product": "MAX",
        "prodname": "OPERA maximum reflectivity composite · ODIM HDF5",
    })
    output = result.GetRasterBand(1)
    output.SetDescription("DBZH")
    output.SetNoDataValue(-9999000.0)
    output.SetMetadataItem("undetect", "nan")
    output.WriteArray(dbz)
    result.FlushCache()


if __name__ == "__main__":
    decode(*sys.argv[1:])
