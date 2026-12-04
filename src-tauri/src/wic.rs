//! Dekodowanie przez Windows Imaging Component – daje dostęp do kodeków
//! zainstalowanych w systemie (HEIC/HEIF, AVIF, RAW z aparatów, JPEG XR, JPEG XL…).

use windows::core::{Interface, HSTRING};
use windows::Win32::Foundation::GENERIC_READ;
use windows::Win32::Graphics::Imaging::*;
use windows::Win32::System::Com::StructuredStorage::PROPVARIANT;
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
};
use windows::Win32::System::Variant::VT_UI2;

pub fn decode(path: &str) -> Result<(u32, u32, Vec<u8>), String> {
    let err = |e: windows::core::Error| format!("Kodek systemowy: {}", e.message());
    unsafe {
        // Może zwrócić błąd, jeśli wątek ma już COM – to nieszkodliwe.
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);

        let factory: IWICImagingFactory =
            CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER).map_err(err)?;
        let decoder = factory
            .CreateDecoderFromFilename(
                &HSTRING::from(path),
                None,
                GENERIC_READ,
                WICDecodeMetadataCacheOnDemand,
            )
            .map_err(err)?;
        let frame = decoder.GetFrame(0).map_err(err)?;
        let transform = orientation(&frame);

        let mut source: IWICBitmapSource =
            WICConvertBitmapSource(&GUID_WICPixelFormat32bppRGBA, &frame).map_err(err)?;
        if transform != WICBitmapTransformRotate0 {
            let rotator = factory.CreateBitmapFlipRotator().map_err(err)?;
            rotator.Initialize(&source, transform).map_err(err)?;
            source = rotator.cast().map_err(err)?;
        }

        let (mut w, mut h) = (0u32, 0u32);
        source.GetSize(&mut w, &mut h).map_err(err)?;
        let stride = w * 4;
        let mut buf = vec![0u8; stride as usize * h as usize];
        source.CopyPixels(std::ptr::null(), stride, &mut buf).map_err(err)?;
        Ok((w, h, buf))
    }
}

/// Odczytuje orientację EXIF i zamienia na transformację WIC.
unsafe fn orientation(frame: &IWICBitmapFrameDecode) -> WICBitmapTransformOptions {
    let value = (|| -> Option<u16> {
        let reader = frame.GetMetadataQueryReader().ok()?;
        let mut var = PROPVARIANT::default();
        reader
            .GetMetadataByName(&HSTRING::from("System.Photo.Orientation"), &mut var)
            .ok()?;
        let inner = &var.Anonymous.Anonymous;
        (inner.vt == VT_UI2).then(|| inner.Anonymous.uiVal)
    })()
    .unwrap_or(1);

    let combine = |a: WICBitmapTransformOptions, b: WICBitmapTransformOptions| {
        WICBitmapTransformOptions(a.0 | b.0)
    };
    match value {
        2 => WICBitmapTransformFlipHorizontal,
        3 => WICBitmapTransformRotate180,
        4 => WICBitmapTransformFlipVertical,
        5 => combine(WICBitmapTransformRotate90, WICBitmapTransformFlipHorizontal),
        6 => WICBitmapTransformRotate90,
        7 => combine(WICBitmapTransformRotate270, WICBitmapTransformFlipHorizontal),
        8 => WICBitmapTransformRotate270,
        _ => WICBitmapTransformRotate0,
    }
}
