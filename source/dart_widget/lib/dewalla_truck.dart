import 'dart:math' as math;

import 'package:flutter/widgets.dart';

part 'van_geometry.dart';

enum DewallaModel {
  truck,
  sprinter,
  transit;

  /// Recognizes the model names used by GPS, including dotted and dotless I.
  static DewallaModel fromName(String? name) {
    final key = (name ?? '')
        .trim()
        .replaceAll('İ', 'I')
        .replaceAll('ı', 'I')
        .replaceAll('\u0307', '')
        .toUpperCase()
        .replaceAll(RegExp(r'\s+'), ' ');
    if (RegExp(r'^MERCEDES(?:[- ]BENZ)? SPRINTER$').hasMatch(key)) {
      return sprinter;
    }
    return key == 'FORD TRANSIT' ? transit : truck;
  }
}

/// Vehicle on a transparent 2:1 canvas. Change the key to replay the entry.
/// Use [brightness] when the app theme differs from the system setting.
class DewallaTruck extends StatefulWidget {
  const DewallaTruck({
    super.key,
    this.width = 192,
    this.model = DewallaModel.truck,
    this.brightness,
    this.muted = false,
    this.showShadow = true,
  }) : assert(width > 0 && width < double.infinity);

  final double width;
  final DewallaModel model;
  final Brightness? brightness;
  final bool muted;
  final bool showShadow;

  @override
  State<DewallaTruck> createState() => _DewallaTruckState();
}

class _DewallaTruckState extends State<DewallaTruck>
    with TickerProviderStateMixin {
  late final _entry = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 800),
  );
  late final _idle = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 1800),
  );
  late final _tilt = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 300),
  );
  late final _motion = Listenable.merge([_entry, _idle, _tilt]);

  bool? _reduced;
  bool _dragging = false;
  Offset _from = Offset.zero;
  Offset _to = Offset.zero;

  Offset get _pointer => Offset.lerp(
    _from, _to, Curves.easeOutCubic.transform(_tilt.value),
  )!;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final reduce = MediaQuery.maybeOf(context)?.disableAnimations ?? false;
    if (_reduced == reduce) return;
    _reduced = reduce;
    if (reduce) {
      _entry.value = 1;
      _idle.reset();
      _tilt.reset();
      _from = _to = Offset.zero;
      _dragging = false;
    } else {
      if (!_entry.isCompleted) _entry.forward();
      // Settle once after the truck enters. A repeating idle animation keeps
      // the Flutter web canvas repainting even when the page is untouched.
      _idle.forward(from: 0);
    }
  }

  void _aim(Offset target) {
    if (_reduced == true || target == _to) return;
    _from = _pointer;
    _to = target;
    _tilt.forward(from: 0);
  }

  void _track(Offset local, Size size) {
    _aim(Offset(
      (local.dx * 2 / size.width - 1).clamp(-1.0, 1.0).toDouble(),
      (local.dy * 2 / size.height - 1).clamp(-1.0, 1.0).toDouble(),
    ));
  }

  void _release() {
    _dragging = false;
    _aim(Offset.zero);
  }

  @override
  void dispose() {
    _entry.dispose();
    _idle.dispose();
    _tilt.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final brightness = widget.brightness ??
        MediaQuery.maybeOf(context)?.platformBrightness ??
        View.of(context).platformDispatcher.platformBrightness;
    final dark = brightness == Brightness.dark;
    return LayoutBuilder(builder: (context, constraints) {
      final width = math.min(
        widget.width,
        math.min(constraints.maxWidth, 2 * constraints.maxHeight),
      );
      if (width <= 0) return const SizedBox.shrink();
      final size = Size(width, width / 2);
      final truck = AnimatedBuilder(
        animation: _motion,
        builder: (context, _) {
          final p = const Cubic(.2, .7, .2, 1).transform(_entry.value);
          final shift = Offset(
            -30 * (1 - p),
            math.sin(_idle.value * math.pi * 2) * 6,
          );
          final pointer = _pointer;
          return Opacity(
            opacity: p,
            child: Transform.translate(
              offset: shift,
              child: RepaintBoundary(
                child: CustomPaint(
                  size: size,
                  painter: _TruckPainter(
                    model: widget.model,
                    dark: dark,
                    muted: widget.muted,
                    shadowOffset: widget.showShadow ? -shift : null,
                    pitch: -8 - 8 * pointer.dy,
                    yaw: -22 + 25 * pointer.dx - 35 * (1 - p),
                  ),
                ),
              ),
            ),
          );
        },
      );
      return Align(
        widthFactor: 1,
        heightFactor: 1,
        child: _reduced == true
            ? truck
            : MouseRegion(
                onHover: (event) {
                  if (!_dragging) _track(event.localPosition, size);
                },
                onExit: (_) {
                  if (!_dragging) _release();
                },
                child: GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onPanStart: (_) => _dragging = true,
                  onPanUpdate: (event) => _track(event.localPosition, size),
                  onPanEnd: (_) => _release(),
                  onPanCancel: _release,
                  child: truck,
                ),
              ),
      );
    });
  }
}

class _TruckPainter extends CustomPainter {
  const _TruckPainter({
    required this.model,
    required this.dark,
    required this.muted,
    required this.shadowOffset,
    required this.pitch,
    required this.yaw,
  });

  final DewallaModel model;
  final bool dark;
  final bool muted;
  final Offset? shadowOffset;
  final double pitch;
  final double yaw;

  static const _planes = <(double, double)>[
    (-14, .55), (-7, .55), (0, 1), (7, .55), (14, 1),
  ];
  static final _box = RRect.fromRectAndRadius(
    const Rect.fromLTWH(2, 6, 36, 16), const Radius.circular(2),
  );
  static final _glass = RRect.fromRectAndRadius(
    const Rect.fromLTWH(44, 12, 6, 4), const Radius.circular(1),
  );
  static final _cab = Path()
    ..moveTo(38, 10)
    ..lineTo(50, 10)
    ..lineTo(58, 17)
    ..lineTo(58, 22)
    ..lineTo(38, 22)
    ..close();
  static final _logo = Path()
    ..moveTo(16, 0)
    ..lineTo(24, 0)
    ..lineTo(24, 17)
    ..cubicTo(24, 22.52, 19.52, 27, 14, 27)
    ..cubicTo(8.48, 27, 4, 22.52, 4, 17)
    ..cubicTo(4, 11.48, 8.48, 7, 14, 7)
    ..lineTo(15, 7)
    ..lineTo(15, 15)
    ..lineTo(14, 15)
    ..cubicTo(12.9, 15, 12, 15.9, 12, 17)
    ..cubicTo(12, 18.1, 12.9, 19, 14, 19)
    ..cubicTo(15.1, 19, 16, 18.1, 16, 17)
    ..close();

  @override
  void paint(Canvas canvas, Size size) {
    if (size.isEmpty) return;
    final unit = size.width / 64;
    final fill = Paint();
    final outline = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = math.min(.95, 2 / unit)
      ..strokeJoin = StrokeJoin.round
      ..strokeCap = StrokeCap.round;

    canvas.save();
    canvas.translate(size.width / 2, size.height / 2);
    final shadow = shadowOffset;
    if (shadow != null) {
      // Keep the ground shadow fixed as the body moves above it.
      final radius = size.width * .49;
      final gradient = RadialGradient(colors: [
        const Color(0xFF000000).withValues(alpha: dark ? .32 : .115),
        const Color(0x00000000),
      ]);
      canvas.save();
      // The van wheel contact points sit about 12–13 units below center.
      final van = model != DewallaModel.truck;
      canvas.translate(shadow.dx, shadow.dy + size.height * (van ? .40 : .44));
      canvas.scale(1, van ? .09 : .06);
      canvas.drawCircle(Offset.zero, radius, Paint()
        ..shader = gradient.createShader(
          Rect.fromCircle(center: Offset.zero, radius: radius),
        ));
      canvas.restore();
    }
    canvas.scale(unit);
    if (model != DewallaModel.truck) {
      _VanGeometry.forModel(model).paint(
        canvas,
        width: size.width,
        variant: (muted ? 2 : 0) + (dark ? 1 : 0),
        pitch: pitch,
        yaw: yaw,
        fill: fill,
        outline: outline,
      );
      canvas.restore();
      return;
    }
    final accent = Color(muted
        ? (dark ? 0xFF78716C : 0xFFA8A29E)
        : (dark ? 0xFFFF6250 : 0xFFD9383A));
    final surface = Color(dark ? 0xFF26221E : 0xFFFFFFFF);
    final wheels = Color(dark ? 0xFFEFECE6 : 0xFF373432);
    final body = Color(dark ? 0xFF3B2823 : 0xFFFAECE8);
    final shell = muted ? Color.lerp(body, surface, .4)! : body;
    final cab = muted ? const Color(0xFF847B75) : accent;
    for (final (z, opacity) in _planes) {
      final transform = Matrix4.identity()
        ..setEntry(3, 2, .0012 * unit)
        ..rotateX(pitch * math.pi / 180)
        ..rotateY(yaw * math.pi / 180)
        ..translateByDouble(0, 0, z / unit, 1);
      canvas.save();
      canvas.transform(transform.storage);
      canvas.translate(-32, -16);
      fill.color = shell.withValues(alpha: (muted ? .4 : 1.0) * opacity);
      canvas.drawRRect(_box, fill);
      outline.color = accent.withValues(alpha: (muted ? .2 : .4) * opacity);
      canvas.drawRRect(_box, outline);
      fill.color = cab.withValues(alpha: opacity);
      canvas.drawPath(_cab, fill);
      fill.color = surface.withValues(alpha: opacity);
      canvas.drawRRect(_glass, fill);
      for (final wheel in const [Offset(14, 24), Offset(48, 24)]) {
        fill.color = wheels.withValues(alpha: opacity);
        canvas.drawCircle(wheel, 4, fill);
        fill.color = surface.withValues(alpha: opacity);
        canvas.drawCircle(wheel, 1.5, fill);
      }
      if (z == 14 && size.width >= 78) {
        canvas.translate(15.65, 9.65);
        canvas.scale(8.7 / 28);
        fill.color = const Color(0xFFED0000);
        canvas.drawPath(_logo, fill);
      }
      canvas.restore();
    }
    canvas.restore();
  }

  @override
  bool shouldRepaint(_TruckPainter oldDelegate) =>
      oldDelegate.model != model ||
      oldDelegate.dark != dark ||
      oldDelegate.muted != muted ||
      oldDelegate.shadowOffset != shadowOffset ||
      oldDelegate.pitch != pitch ||
      oldDelegate.yaw != yaw;
}

// A side is a reusable local path. A face joins the two sides in depth,
// so only its projected vertices need to change while the van turns.
class _VanLayer {
  _VanLayer(List<dynamic> row)
      : colors = [
          for (final argb in _vanColors[row[0]]!)
            Color(argb).withValues(alpha: (row[1] as num).toDouble()),
        ],
        stroke = (row[2] as num).toDouble(),
        minWidth = row.length > 4 ? (row[4] as num).toDouble() : 0,
        path = row[3] is String ? _parsePath(row[3] as String) : null,
        vertices = row[3] is List ? _numbers(row[3] as List) : null;

  final List<Color> colors;
  final double stroke;
  final double minWidth;
  final Path? path;
  final List<double>? vertices;

  static List<double> _numbers(List<dynamic> data) =>
      [for (final value in data) (value as num).toDouble()];

  // The source only contains explicit absolute move, line and cubic commands.
  static final _tokens = RegExp(r'[MLCZ]|-?\d*\.?\d+');

  static Path _parsePath(String data) {
    final path = Path();
    final tokens = _tokens.allMatches(data).iterator;
    double coordinate() {
      if (!tokens.moveNext()) throw FormatException('Missing coordinate', data);
      return double.parse(tokens.current[0]!);
    }

    while (tokens.moveNext()) {
      switch (tokens.current[0]) {
        case 'M':
          path.moveTo(coordinate(), coordinate());
        case 'L':
          path.lineTo(coordinate(), coordinate());
        case 'C':
          path.cubicTo(
            coordinate(), coordinate(), coordinate(),
            coordinate(), coordinate(), coordinate(),
          );
        case 'Z':
          path.close();
        default:
          throw FormatException('Unexpected path command', data);
      }
    }
    return path;
  }

  Path project(Matrix4 transform, double depth) {
    final points = vertices!;
    final m = transform.storage;
    final result = Path();
    for (var i = 0; i < points.length; i += 3) {
      final x = points[i] - 32;
      final y = points[i + 1] - 16;
      final z = points[i + 2] * depth;
      final w = m[3] * x + m[7] * y + m[11] * z + m[15];
      final px = (m[0] * x + m[4] * y + m[8] * z + m[12]) / w;
      final py = (m[1] * x + m[5] * y + m[9] * z + m[13]) / w;
      if (i == 0) {
        result.moveTo(px, py);
      } else {
        result.lineTo(px, py);
      }
    }
    if (stroke == 0) result.close();
    return result;
  }
}

class _VanGeometry {
  _VanGeometry(Map<String, dynamic> data)
      : depth = (data['depth'] as num).toDouble(),
        wheels = _VanLayer._numbers(data['wheels'] as List),
        logo = _VanLayer._numbers(data['logo'] as List),
        far = _layers(data['far'] as List),
        faces = _layers(data['faces'] as List),
        near = _layers(data['near'] as List);

  final double depth;
  final List<double> wheels;
  final List<double> logo;
  final List<_VanLayer> far;
  final List<_VanLayer> faces;
  final List<_VanLayer> near;
  late final _vents = <Offset>[
    for (final x in wheels.take(2))
      for (var i = 0; i < 6; i++)
        Offset(
          x + math.cos(i * math.pi / 3) * wheels[3] * .41,
          wheels[2] + math.sin(i * math.pi / 3) * wheels[3] * .41,
        ),
  ];

  static List<_VanLayer> _layers(List<dynamic> rows) =>
      [for (final row in rows) _VanLayer(row as List)];

  static final _cache = <DewallaModel, _VanGeometry>{};

  static _VanGeometry forModel(DewallaModel model) =>
      _cache.putIfAbsent(model, () => _VanGeometry(_vans[model.name]!));

  void paint(
    Canvas canvas, {
    required double width,
    required int variant,
    required double pitch,
    required double yaw,
    required Paint fill,
    required Paint outline,
  }) {
    final unit = width / 64;
    final detailed = width >= 90;
    final transform = Matrix4.identity();
    if (detailed) {
      transform
        ..setEntry(3, 2, .0012 * unit)
        ..rotateX(pitch * math.pi / 180)
        ..rotateY(yaw * math.pi / 180);
    }

    void drawLayers(List<_VanLayer> layers) {
      for (final layer in layers) {
        if (width < layer.minWidth) continue;
        final paint = layer.stroke == 0 ? fill : outline;
        if (layer.stroke > 0) {
          outline.strokeWidth = math.max(layer.stroke, .75 / unit);
        }
        paint.color = layer.colors[variant];
        canvas.drawPath(layer.path ?? layer.project(transform, depth), paint);
      }
    }

    final tire = Color(_vanColors['tire']![variant]);
    final alloy = Color(_vanColors['alloy']![variant]);
    final hub = Color(_vanColors['hub']![variant]);

    void side(bool front) {
      final z = !detailed ? 0.0 : (front ? depth : -depth);
      final sideMatrix = transform.clone()..translateByDouble(-32, -16, z, 1);
      canvas.save();
      canvas.transform(sideMatrix.storage);
      drawLayers(front ? near : far);
      final radius = wheels[3];
      for (var i = 0; i < 2; i++) {
        final center = Offset(wheels[i], wheels[2]);
        fill.color = front ? tire : tire.withValues(alpha: .85);
        canvas.drawCircle(center, radius, fill);
        if (!front) continue;
        fill.color = alloy;
        canvas.drawCircle(center, radius * .62, fill);
        if (detailed) {
          fill.color = hub;
          canvas.drawCircle(center, radius * .2, fill);
        }
      }
      if (front && width >= 125) {
        fill.color = hub;
        for (final vent in _vents) {
          canvas.drawCircle(vent, radius * .088, fill);
        }
      }
      if (front && width >= 58) {
        canvas.translate(logo[0], logo[1]);
        canvas.scale(logo[2] / 28);
        fill.color = const Color(0xFFED0000);
        canvas.drawPath(_TruckPainter._logo, fill);
      }
      canvas.restore();
    }

    if (detailed) {
      side(false);
      drawLayers(faces);
    }
    side(true);
  }
}
