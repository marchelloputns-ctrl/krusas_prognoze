"""Convert the georeferenced DBZH raster in a public ODIM HDF5 file."""

from datetime import datetime, timezone
from math import isfinite
import re
import sys

import numpy as np
from osgeo import gdal, osr


NODATA = -9999000.0
UNDETECT = -9998999.0
OPERA_PROJECTION = "+proj=laea +lat_0=55 +lon_0=10 +x_0=1950000 +y_0=-2100000 +ellps=WGS84 +units=m +no_defs"


def decode(source_path, target_path, expected_time, provider="opera"):
    gdal.UseExceptions()
    container = gdal.Open(source_path)
    metadata = container.GetMetadata()
    reserve = provider == "kaia"
    if metadata.get("what_object") not in (("IMAGE", "COMP", "CVOL", "SCAN") if reserve else ("COMP",)):
        raise ValueError("Unexpected ODIM object: " + str(metadata.get("what_object")))

    nominal = datetime.strptime(metadata["what_date"] + metadata["what_time"], "%Y%m%d%H%M%S").replace(tzinfo=timezone.utc)
    expected = datetime.fromisoformat(expected_time.replace("Z", "+00:00"))
    if abs((nominal - expected).total_seconds()) > (300 if reserve else 0):
        raise ValueError("ODIM nominal time does not match the source filename")

    data_keys = [
        key for key, value in sorted(metadata.items())
        if re.fullmatch(r"dataset\d+_data\d+_what_quantity", key) and value == "DBZH"
    ]
    if not data_keys:
        quantities = [value for key, value in metadata.items() if key.endswith("_what_quantity")]
        raise ValueError("ODIM file lacks DBZH. Quantities: " + ", ".join(quantities[:10]))
    dataset, band, _, _ = data_keys[0].split("_")
    product = metadata.get(f"{dataset}_what_product")
    if product not in (("CAPPI", "PCAPPI", "MAX", "PPI") if reserve else ("MAX",)):
        raise ValueError("Unexpected ODIM DBZH product: " + str(product))

    raster = gdal.Open(f'HDF5:"{source_path}"://{dataset}/{band}/data')
    geography = metadata if "where_xsize" in metadata else {
        key[len(dataset)+1:]: value for key, value in metadata.items() if key.startswith(dataset + "_where_")
    }
    cols, rows = int(geography["where_xsize"]), int(geography["where_ysize"])
    if (cols, rows) != (raster.RasterXSize, raster.RasterYSize) or not 0 < cols * rows <= 20_000_000:
        raise ValueError("Invalid ODIM grid dimensions")
    projection = geography["where_projdef"]
    if not re.fullmatch(r"\+[-\w.+= ]+", projection) or (not reserve and "+proj=laea" not in projection.split()):
        raise ValueError("Unexpected OPERA projection")
    geographic = osr.SpatialReference()
    geographic.ImportFromEPSG(4326)
    geographic.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    projected = osr.SpatialReference()
    projected.ImportFromProj4(projection)
    projected.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    transform = osr.CoordinateTransformation(geographic, projected)
    dx, dy = float(geography["where_xscale"]), float(geography["where_yscale"])
    if "where_UL_lon" in geography:
        origin_x, origin_y, _ = transform.TransformPoint(float(geography["where_UL_lon"]), float(geography["where_UL_lat"]))
    else:
        origin_x, bottom, _ = transform.TransformPoint(float(geography["where_LL_lon"]), float(geography["where_LL_lat"]))
        origin_y = bottom + rows * dy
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
    dbz[raw == undetect] = UNDETECT
    dbz[raw == nodata] = NODATA

    options = ["TILED=YES", "COMPRESS=DEFLATE", "PREDICTOR=3"]
    driver = gdal.GetDriverByName("MEM" if reserve else "GTiff")
    result = driver.Create("" if reserve else target_path, cols, rows, 1, gdal.GDT_Float32, options=[] if reserve else options)
    result.SetGeoTransform((origin_x, dx, 0, origin_y, 0, -dy))
    result.SetSpatialRef(projected)
    result.SetMetadata({
        "date": nominal.strftime("%Y%m%d"),
        "time": nominal.strftime("%H%M%S"),
        "object": "COMP",
        "product": product,
        "prodname": "Sürgavere DBZH · " + product if reserve else "OPERA maximum reflectivity composite · ODIM HDF5",
    })
    output = result.GetRasterBand(1)
    output.SetDescription("DBZH")
    output.SetNoDataValue(NODATA)
    output.SetMetadataItem("undetect", str(UNDETECT))
    output.WriteArray(dbz)
    result.FlushCache()
    if reserve:
        # Preserve the original samples with nearest-neighbour mapping onto a projected grid.
        warped = gdal.Warp(
            target_path, result, dstSRS=OPERA_PROJECTION, xRes=dx, yRes=dy,
            resampleAlg="near", srcNodata=NODATA, dstNodata=NODATA, creationOptions=options,
        )
        warped.SetMetadata(result.GetMetadata())
        target_band = warped.GetRasterBand(1)
        target_band.SetDescription("DBZH")
        target_band.SetMetadataItem("undetect", str(UNDETECT))
        warped.FlushCache()


if __name__ == "__main__":
    decode(*sys.argv[1:])
